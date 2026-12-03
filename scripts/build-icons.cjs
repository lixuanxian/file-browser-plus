const path = require('node:path');
const sharp = require('sharp');

const media = path.resolve(__dirname, '..', 'media');
sharp(path.join(media, 'icon.svg')).resize(256, 256).png().toFile(path.join(media, 'icon.png'))
  .then(() => console.log('Built media/icon.png (256 × 256).'))
  .catch(error => { console.error(error); process.exitCode = 1; });
