import fs from 'fs';
import { PNG } from 'pngjs';

const data = fs.readFileSync('test_chat_page_now.png');
const png = PNG.sync.read(data);
console.log(`test_chat_page_now.png size: ${png.width}x${png.height}`);
