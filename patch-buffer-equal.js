const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, 'node_modules', 'buffer-equal-constant-time', 'index.js');

if (fs.existsSync(filePath)) {
  let content = fs.readFileSync(filePath, 'utf8');

  // Apply the patch if not already applied
  if (!content.includes('if (SlowBuffer && SlowBuffer.prototype)')) {
    content = content.replace(
      'Buffer.prototype.equal = SlowBuffer.prototype.equal = function equal(that) {',
      `Buffer.prototype.equal = function equal(that) {\n    return bufferEq(this, that);\n  };\n  if (SlowBuffer && SlowBuffer.prototype) {\n    SlowBuffer.prototype.equal = function equal(that) {`
    ).replace(
      'var origSlowBufEqual = SlowBuffer.prototype.equal;',
      'var origSlowBufEqual = SlowBuffer && SlowBuffer.prototype ? SlowBuffer.prototype.equal : undefined;'
    ).replace(
      'SlowBuffer.prototype.equal = origSlowBufEqual;',
      'if (SlowBuffer && SlowBuffer.prototype) {\n    SlowBuffer.prototype.equal = origSlowBufEqual;\n  }'
    );

    fs.writeFileSync(filePath, content, 'utf8');
    console.log('Patched buffer-equal-constant-time for Node 26+ compatibility.');
  } else {
    console.log('buffer-equal-constant-time is already patched.');
  }
}
