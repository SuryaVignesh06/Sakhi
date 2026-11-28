import fs from 'fs';
import { PNG } from 'pngjs';

function inspect(file) {
  const data = fs.readFileSync(file);
  const png = PNG.sync.read(data);
  console.log(`${file}: ${png.width}x${png.height}`);
  
  // Inspect bottom-left 5x5 corner
  console.log('Bottom-left corner pixels (x=0..4, y=height-5..height-1):');
  for (let y = png.height - 5; y < png.height; y++) {
    let row = '';
    for (let x = 0; x < 5; x++) {
      const idx = (png.width * y + x) << 2;
      const a = png.data[idx + 3];
      const r = png.data[idx];
      const g = png.data[idx + 1];
      const b = png.data[idx + 2];
      row += `[${x},${y}: a=${a} rgb(${r},${g},${b})] `;
    }
    console.log(row);
  }
}

inspect('test_siri_pill_shell.png');
inspect('test_siri_pill_wrapper.png');
