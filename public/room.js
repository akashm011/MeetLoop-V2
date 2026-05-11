/* ============================================================
   MeetLoop Room Script  v2.0
   Fixes:
   1. Camera light stays on  → stop ALL tracks on every exit path
                               (pagehide, leave button, kick)
   2. Media state broadcast  → emit media-state-change so others
                               see mute/video icons update in real-time
   3. Back-button meeting    → location.replace() + block bfcache
   4. Mirror video           → local video gets scaleX(-1) CSS class
   5. Admin controls         → host can kick/mute/video-off others
   6. Join toast             → popup when new participant enters
   ============================================================ */

const socket = io();
const peers     = {};    // peerId → MediaConnection
const peerNames = {};    // peerId → name
const videoTiles = {};   // peerId → tile DOM element
const peerMediaState = {};// peerId → { isMuted, isVideoOff }

let myVideoStream = null;
let myPeerId      = null;
let isMuted       = false;
let isVideoOff    = false;
let unreadChat    = 0;
let activeSidebar = null;
let currentPage   = 0;
const TILES_PER_PAGE = 9;
let allTileIds = [];

// Flags to synchronise getUserMedia + peer.on('open')
let _streamReady = false;
let _peerReady   = false;
let _cameraError = false;

/* ─── MEETING TIMER ─────────────────────────────────────────── */
let timerSeconds = 0;
const timerInterval = setInterval(() => {
  timerSeconds++;
  const m = Math.floor(timerSeconds / 60).toString().padStart(2, '0');
  const s = (timerSeconds % 60).toString().padStart(2, '0');
  document.getElementById('meetingTimer').textContent = `${m}:${s}`;
}, 1000);

/* ─── PEER JS ───────────────────────────────────────────────── */
const peer = new Peer(undefined, {
  path: '/peerjs',
  host: window.location.hostname,
  port: window.location.port || (window.location.protocol === 'https:' ? 443 : 80),
});

peer.on('open', (id) => {
  myPeerId = id;
  _peerReady = true;
  _tryInitRoom();
});

peer.on('error', (err) => console.error('PeerJS error:', err));

/* ─── GET USER MEDIA ────────────────────────────────────────── */
navigator.mediaDevices
  .getUserMedia({ video: true, audio: true })
  .then((stream) => {
    myVideoStream = stream;
    _streamReady  = true;
    _tryInitRoom();
  })
  .catch((err) => {
    console.warn('Camera/mic unavailable:', err.message);
    _cameraError  = true;
    _streamReady  = true;
    _tryInitRoom();
  });

/* ─── INIT (called when BOTH peer + stream are ready) ───────── */
function _tryInitRoom() {
  if (!_streamReady || !_peerReady) return;

  if (_cameraError || !myVideoStream) {
    addVideoOffTile(myPeerId, CURRENT_USER.name, true);
    isVideoOff = true;
    updateVideoBtn();
  } else {
    addVideoTile(myPeerId, myVideoStream, CURRENT_USER.name, true);
  }

  socket.emit('join-room', ROOMID, myPeerId, CURRENT_USER.name);

  // ── Answer incoming calls ─────────────────────────────────────
  peer.on('call', (call) => {
    const stream = myVideoStream || new MediaStream();
    call.answer(stream);
    call.on('stream', (remoteStream) => {
      if (!videoTiles[call.peer]) {
        addVideoTile(call.peer, remoteStream, peerNames[call.peer] || 'User', false);
      }
    });
    call.on('close', () => removeTile(call.peer));
    call.on('error', () => removeTile(call.peer));
    peers[call.peer] = call;
  });

  // ── New user joined → call them ───────────────────────────────
  socket.on('user-connected', (userId, userName) => {
    peerNames[userId] = userName || 'User';
    peerMediaState[userId] = { isMuted: false, isVideoOff: false };
    setTimeout(() => connectToUser(userId, myVideoStream || new MediaStream()), 1000);
  });
}

/* ─── CONNECT TO NEW USER ───────────────────────────────────── */
function connectToUser(userId, stream) {
  const call = peer.call(userId, stream);
  if (!call) return;
  call.on('stream', (remoteStream) => {
    if (!videoTiles[userId]) {
      addVideoTile(userId, remoteStream, peerNames[userId] || 'User', false);
    }
  });
  call.on('close', () => removeTile(userId));
  call.on('error', () => removeTile(userId));
  peers[userId] = call;
}

/* ─── SOCKET EVENTS ─────────────────────────────────────────── */
socket.on('user-disconnected', (userId) => {
  if (peers[userId]) { peers[userId].close(); delete peers[userId]; }
  removeTile(userId);
});

socket.on('participants-update', (list) => {
  renderParticipants(list);
  document.getElementById('participantCount').textContent = list.length;
});

socket.on('createMessage', (message, senderName) => {
  appendChatMessage(message, senderName, false);
  if (activeSidebar !== 'chat') {
    unreadChat++;
    const badge = document.getElementById('chatUnread');
    badge.textContent = unreadChat;
    badge.classList.remove('ctrl-badge--hidden');
    badge.classList.add('show');
  }
});

// ── Join toast from others ────────────────────────────────────
socket.on('user-joined-toast', (userName) => {
  showJoinToast(userName);
});

// ── Media state update from other participants ────────────────
socket.on('peer-media-update', (peerId, type, value) => {
  if (!peerMediaState[peerId]) peerMediaState[peerId] = {};
  peerMediaState[peerId][type === 'audio' ? 'isMuted' : 'isVideoOff'] = value;
  updatePeerTileIcons(peerId, type, value);
});

// ── Admin: host force-muted me ────────────────────────────────
socket.on('force-mute', () => {
  if (!isMuted) muteUnmute();
  showCopyToast('The host muted your microphone.');
});

// ── Admin: host forced my video off ──────────────────────────
socket.on('force-video-off', () => {
  if (!isVideoOff) playStop();
  showCopyToast('The host turned off your camera.');
});

// ── Kicked by admin ───────────────────────────────────────────
socket.on('you-were-kicked', (reason) => {
  document.getElementById('kickedMsg').textContent = reason || 'You were removed from the meeting.';
  document.getElementById('kickedModal').classList.add('show');
  _cleanupMedia();
});

/* ─── VIDEO TILES ───────────────────────────────────────────── */
function addVideoTile(peerId, stream, name, isLocal) {
  if (videoTiles[peerId]) return;

  const tile = document.createElement('div');
  tile.className = 'video-tile';
  tile.id = `tile-${peerId}`;

  const video = document.createElement('video');
  video.srcObject  = stream;
  video.muted      = isLocal;   // never echo your own audio
  video.autoplay   = true;
  video.playsInline = true;
  // FIX 4: local video gets CSS mirror-flip so it looks like a normal camera
  //        (not a selfie mirror). Remote videos are untouched.
  if (isLocal) video.classList.add('video--local');
  video.addEventListener('loadedmetadata', () => video.play().catch(() => {}));

  const overlay = document.createElement('div');
  overlay.className = 'video-tile-overlay';
  overlay.innerHTML = `
    <span class="video-tile-name">${escapeHtml(name)}${isLocal ? ' (You)' : ''}</span>
    <div class="video-tile-icons">
      <div class="video-tile-icon" id="mic-icon-${peerId}"><i class="ri-mic-line"></i></div>
      <div class="video-tile-icon" id="vid-icon-${peerId}" style="display:none"><i class="ri-video-off-line"></i></div>
    </div>`;

  tile.appendChild(video);
  tile.appendChild(overlay);
  videoTiles[peerId] = tile;

  if (!allTileIds.includes(peerId)) allTileIds.push(peerId);
  renderVideoGrid();
}

function addVideoOffTile(peerId, name, isLocal) {
  if (videoTiles[peerId]) return;
  const tile = document.createElement('div');
  tile.className = 'video-tile';
  tile.id = `tile-${peerId}`;
  tile.innerHTML = `
    <div class="video-off-placeholder">
      <div class="video-off-avatar">${escapeHtml(name.charAt(0).toUpperCase())}</div>
      <div class="video-off-name">${escapeHtml(name)}${isLocal ? ' (You)' : ''}</div>
    </div>
    <div class="video-tile-overlay">
      <span class="video-tile-name">${escapeHtml(name)}${isLocal ? ' (You)' : ''}</span>
      <div class="video-tile-icons">
        <div class="video-tile-icon muted" id="mic-icon-${peerId}"><i class="ri-mic-line"></i></div>
        <div class="video-tile-icon muted" id="vid-icon-${peerId}"><i class="ri-video-off-line"></i></div>
      </div>
    </div>`;
  videoTiles[peerId] = tile;
  if (!allTileIds.includes(peerId)) allTileIds.push(peerId);
  renderVideoGrid();
}

function removeTile(peerId) {
  if (videoTiles[peerId]) { videoTiles[peerId].remove(); delete videoTiles[peerId]; }
  const idx = allTileIds.indexOf(peerId);
  if (idx !== -1) allTileIds.splice(idx, 1);
  delete peerNames[peerId];
  delete peerMediaState[peerId];
  renderVideoGrid();
}

function renderVideoGrid() {
  const grid = document.getElementById('video-grid');
  grid.innerHTML = '';
  const totalPages = Math.ceil(allTileIds.length / TILES_PER_PAGE);
  if (currentPage >= totalPages) currentPage = Math.max(0, totalPages - 1);
  const pageIds = allTileIds.slice(currentPage * TILES_PER_PAGE, (currentPage + 1) * TILES_PER_PAGE);
  grid.setAttribute('data-count', Math.min(pageIds.length, 9));
  pageIds.forEach(id => { if (videoTiles[id]) grid.appendChild(videoTiles[id]); });
  const pagEl = document.getElementById('videoPagination');
  if (totalPages > 1) {
    pagEl.style.display = 'flex';
    document.getElementById('pageIndicator').textContent = `${currentPage + 1} / ${totalPages}`;
    document.getElementById('prevPage').disabled = currentPage === 0;
    document.getElementById('nextPage').disabled = currentPage >= totalPages - 1;
  } else {
    pagEl.style.display = 'none';
  }
}

function changePage(dir) {
  const totalPages = Math.ceil(allTileIds.length / TILES_PER_PAGE);
  currentPage = Math.max(0, Math.min(totalPages - 1, currentPage + dir));
  renderVideoGrid();
}

/* Update icons on another participant's tile when their media state changes */
function updatePeerTileIcons(peerId, type, value) {
  if (type === 'audio') {
    const micIcon = document.getElementById(`mic-icon-${peerId}`);
    if (micIcon) {
      micIcon.innerHTML = value ? '<i class="ri-mic-off-fill"></i>' : '<i class="ri-mic-line"></i>';
      micIcon.className = `video-tile-icon${value ? ' muted' : ''}`;
    }
  }
  if (type === 'video') {
    const tile  = videoTiles[peerId];
    const vidIcon = document.getElementById(`vid-icon-${peerId}`);
    if (!tile) return;
    const video = tile.querySelector('video');
    const ph    = tile.querySelector('.video-off-placeholder');
    if (value) { // video turned OFF by remote peer
      if (video) video.style.display = 'none';
      if (vidIcon) { vidIcon.style.display = ''; vidIcon.className = 'video-tile-icon muted'; }
      if (!ph) {
        const newPh = document.createElement('div');
        newPh.className = 'video-off-placeholder';
        newPh.innerHTML = `
          <div class="video-off-avatar">${escapeHtml((peerNames[peerId] || 'U').charAt(0).toUpperCase())}</div>
          <div class="video-off-name">${escapeHtml(peerNames[peerId] || 'User')}</div>`;
        tile.insertBefore(newPh, tile.querySelector('.video-tile-overlay'));
      } else { ph.style.display = 'flex'; }
    } else { // video turned ON
      if (video) video.style.display = 'block';
      if (vidIcon) vidIcon.style.display = 'none';
      if (ph) ph.style.display = 'none';
    }
  }
}

/* ─── CONTROLS ──────────────────────────────────────────────── */
function muteUnmute() {
  if (!myVideoStream) return;
  isMuted = !isMuted;
  myVideoStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
  updateMicBtn();
  // FIX 2: tell everyone our mic state changed
  socket.emit('media-state-change', 'audio', isMuted);
  const micIcon = document.getElementById(`mic-icon-${myPeerId}`);
  if (micIcon) {
    micIcon.innerHTML = isMuted ? '<i class="ri-mic-off-fill"></i>' : '<i class="ri-mic-line"></i>';
    micIcon.className = `video-tile-icon${isMuted ? ' muted' : ''}`;
  }
}

function updateMicBtn() {
  const btn = document.getElementById('micBtn');
  btn.innerHTML = isMuted
    ? '<i class="ri-mic-off-fill"></i><span>Unmute</span>'
    : '<i class="ri-mic-line"></i><span>Mute</span>';
  btn.classList.toggle('danger', isMuted);
}

function playStop() {
  if (!myVideoStream && !_cameraError) return;
  isVideoOff = !isVideoOff;

  if (myVideoStream) {
    myVideoStream.getVideoTracks().forEach(t => t.enabled = !isVideoOff);
  }

  const tile = videoTiles[myPeerId];
  if (tile) {
    const video = tile.querySelector('video');
    const ph    = tile.querySelector('.video-off-placeholder');
    const vidIcon = document.getElementById(`vid-icon-${myPeerId}`);
    if (isVideoOff) {
      if (video) video.style.display = 'none';
      if (vidIcon) { vidIcon.style.display = ''; vidIcon.className = 'video-tile-icon muted'; }
      if (!ph) {
        const newPh = document.createElement('div');
        newPh.className = 'video-off-placeholder';
        newPh.innerHTML = `
          <div class="video-off-avatar">${CURRENT_USER.name.charAt(0).toUpperCase()}</div>
          <div class="video-off-name">${CURRENT_USER.name} (You)</div>`;
        tile.insertBefore(newPh, tile.querySelector('.video-tile-overlay'));
      } else { ph.style.display = 'flex'; }
    } else {
      if (video) video.style.display = 'block';
      if (vidIcon) vidIcon.style.display = 'none';
      if (ph) ph.style.display = 'none';
    }
  }

  updateVideoBtn();
  // FIX 2: tell everyone our video state changed
  socket.emit('media-state-change', 'video', isVideoOff);
}

function updateVideoBtn() {
  const btn = document.getElementById('videoBtn');
  btn.innerHTML = isVideoOff
    ? '<i class="ri-video-off-line"></i><span>Start Video</span>'
    : '<i class="ri-video-on-line"></i><span>Stop Video</span>';
  btn.classList.toggle('danger', isVideoOff);
}

/* ─── LEAVE MEETING ─────────────────────────────────────────── */
function leaveMeeting() {
  document.getElementById('leaveModal').classList.add('show');
}
function closeLeaveModal() {
  document.getElementById('leaveModal').classList.remove('show');
}

function confirmLeave() {
  _cleanupMedia();
  socket.emit('leave-room', ROOMID, myPeerId);
  socket.disconnect();
  if (peer && !peer.destroyed) peer.destroy();
  clearInterval(timerInterval);
  // FIX 3: replace() removes the room from history → back button goes to dashboard,
  //         forward button can't return to meeting
  window.location.replace('/home');
}

// FIX 3: Called when kicked — same cleanup but no "Stay" option
function forceLeave() {
  _cleanupMedia();
  socket.disconnect();
  if (peer && !peer.destroyed) peer.destroy();
  clearInterval(timerInterval);
  window.location.replace('/home');
}

// FIX 1: Central cleanup — stops ALL media tracks (turns off camera light)
function _cleanupMedia() {
  if (myVideoStream) {
    myVideoStream.getTracks().forEach(t => t.stop());
    myVideoStream = null;
  }
  Object.values(peers).forEach(call => { try { call.close(); } catch (e) {} });
}

// FIX 1 & 3: pagehide fires for EVERY navigation (back, forward, close, refresh)
//            including when page goes into back-forward cache (bfcache)
window.addEventListener('pagehide', () => {
  _cleanupMedia();
  if (myPeerId && socket.connected) {
    socket.emit('leave-room', ROOMID, myPeerId);
  }
});

// FIX 3: If browser restores page from bfcache on "Forward" → redirect to home
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    window.location.replace('/home');
  }
});

// Close leave modal on backdrop click
document.getElementById('leaveModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('leaveModal')) closeLeaveModal();
});

/* ─── SIDEBAR ────────────────────────────────────────────────── */
function toggleSidebar(panel) {
  activeSidebar === panel ? closeSidebar() : openSidebar(panel);
}
function openSidebar(panel) {
  activeSidebar = panel;
  document.getElementById('roomSidebar').classList.add('open');
  switchTab(panel);
  if (panel === 'chat') {
    unreadChat = 0;
    const badge = document.getElementById('chatUnread');
    badge.classList.add('ctrl-badge--hidden'); badge.classList.remove('show');
    setTimeout(() => {
      const msgs = document.getElementById('chatMessages');
      msgs.scrollTop = msgs.scrollHeight;
    }, 50);
  }
  document.getElementById('participantsBtn').classList.toggle('active', panel === 'participants');
  document.getElementById('chatBtn').classList.toggle('active', panel === 'chat');
}
function closeSidebar() {
  activeSidebar = null;
  document.getElementById('roomSidebar').classList.remove('open');
  document.getElementById('participantsBtn').classList.remove('active');
  document.getElementById('chatBtn').classList.remove('active');
}
function switchTab(tab) {
  document.getElementById('panelParticipants').style.display = tab === 'participants' ? 'flex' : 'none';
  document.getElementById('panelChat').style.display         = tab === 'chat'         ? 'flex' : 'none';
  document.getElementById('tabParticipants').classList.toggle('active', tab === 'participants');
  document.getElementById('tabChat').classList.toggle('active', tab === 'chat');
  if (tab === 'chat') {
    setTimeout(() => document.getElementById('chatInput').focus(), 50);
    const msgs = document.getElementById('chatMessages');
    msgs.scrollTop = msgs.scrollHeight;
  }
}

/* ─── PARTICIPANTS LIST ──────────────────────────────────────── */
function renderParticipants(list) {
  const el = document.getElementById('participantsList');
  if (!list || !list.length) {
    el.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:13px">No participants yet</div>';
    return;
  }
  el.innerHTML = list.map(p => {
    const isMe = p.userId === myPeerId;
    const hostBadge = p.isHost ? '<span class="participant-host-badge"><i class="ri-shield-star-line"></i> Host</span>' : '';
    // FIX 5: admin controls only visible to the host, and not on their own row
    const adminControls = (IS_HOST && !isMe && !p.isHost) ? `
      <div class="admin-controls">
        <button class="admin-btn" title="${p.isMuted ? 'Already muted' : 'Mute'}"
          onclick="adminMute('${p.userId}')" ${p.isMuted ? 'disabled' : ''}>
          <i class="ri-mic-off-fill"></i>
        </button>
        <button class="admin-btn" title="${p.isVideoOff ? 'Video already off' : 'Turn off camera'}"
          onclick="adminVideoOff('${p.userId}')" ${p.isVideoOff ? 'disabled' : ''}>
          <i class="ri-video-off-line"></i>
        </button>
        <button class="admin-btn admin-btn--danger" title="Remove from meeting"
          onclick="adminKick('${p.userId}')">
          <i class="ri-user-unfollow-line"></i>
        </button>
      </div>` : '';

    return `
      <div class="participant-item">
        <div class="participant-avatar">${(p.userName || 'U').charAt(0).toUpperCase()}</div>
        <div class="participant-info">
          <div class="participant-name">
            ${escapeHtml(p.userName || 'User')}
            ${isMe ? '<span class="participant-you">(you)</span>' : ''}
            ${hostBadge}
          </div>
        </div>
        <div class="participant-icons">
          <span class="participant-icon${p.isMuted ? ' muted' : ''}" title="${p.isMuted ? 'Muted' : 'Audio on'}">
            <i class="ri-mic-${p.isMuted ? 'off-fill' : 'line'}"></i>
          </span>
          <span class="participant-icon${p.isVideoOff ? ' muted' : ''}" title="${p.isVideoOff ? 'Video off' : 'Video on'}">
            <i class="ri-video-${p.isVideoOff ? 'off' : 'on'}-line"></i>
          </span>
        </div>
        ${adminControls}
      </div>`;
  }).join('');
}

/* ─── ADMIN ACTIONS ─────────────────────────────────────────── */
function adminKick(peerId) {
  if (!IS_HOST) return;
  if (confirm(`Remove this participant from the meeting?`)) {
    socket.emit('admin-kick', peerId);
  }
}
function adminMute(peerId) {
  if (!IS_HOST) return;
  socket.emit('admin-force-mute', peerId);
}
function adminVideoOff(peerId) {
  if (!IS_HOST) return;
  socket.emit('admin-force-video-off', peerId);
}

/* ─── CHAT ───────────────────────────────────────────────────── */
function sendChat() {
  const input = document.getElementById('chatInput');
  const msg = input.value.trim();
  if (!msg) return;
  socket.emit('message', msg, CURRENT_USER.name);
  appendChatMessage(msg, CURRENT_USER.name, true);
  input.value = '';
}

document.getElementById('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
});

function appendChatMessage(msg, senderName, isOwn) {
  const msgs = document.getElementById('chatMessages');
  const empty = msgs.querySelector('.chat-empty');
  if (empty) empty.remove();
  const time = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const div = document.createElement('div');
  div.className = `chat-msg ${isOwn ? 'own' : 'other'}`;
  div.innerHTML = `
    <div class="chat-msg-header">
      <span class="chat-msg-name">${escapeHtml(senderName)}</span>
      <span class="chat-msg-time">${time}</span>
    </div>
    <div class="chat-msg-bubble">${escapeHtml(msg)}</div>`;
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
}

// Initialize chat with empty state
document.getElementById('chatMessages').innerHTML = `
  <div class="chat-empty">
    <i class="ri-chat-3-line"></i>
    <p>No messages yet.<br>Say hello to everyone!</p>
  </div>`;

/* ─── INVITE / COPY ─────────────────────────────────────────── */
document.getElementById('copyInviteBtn').addEventListener('click', copyInviteLink);
document.getElementById('roomIdDisplay').addEventListener('click', copyInviteLink);

function copyInviteLink() {
  const link = `${window.location.origin}/join/${ROOMID}`;
  navigator.clipboard.writeText(link).then(() => showCopyToast('Invite link copied!'));
}

function showCopyToast(msg) {
  const toast = document.getElementById('copyToast');
  document.getElementById('copyToastMsg').textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3000);
}

/* ─── JOIN TOAST ────────────────────────────────────────────── */
// FIX 6: Show a slide-in notification when someone new enters
function showJoinToast(userName) {
  const container = document.getElementById('joinToastContainer');
  const toast = document.createElement('div');
  toast.className = 'join-toast';
  toast.innerHTML = `
    <div class="join-toast-avatar">${escapeHtml((userName || 'U').charAt(0).toUpperCase())}</div>
    <div class="join-toast-text">
      <span class="join-toast-name">${escapeHtml(userName)}</span>
      <span class="join-toast-sub">joined the meeting</span>
    </div>`;
  container.appendChild(toast);
  // Trigger animation
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 400);
  }, 3500);
}

/* ─── HELPERS ────────────────────────────────────────────────── */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
