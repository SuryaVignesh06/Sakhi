import { chromium } from 'playwright';
import path from 'path';

const ARTIFACT_DIR = 'C:/Users/surya/.gemini/antigravity/brain/22f93674-8869-489d-923e-2359e3b9e2b2';

async function test() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    document.body.style.backgroundColor = '#404552'; // contrast background so black ears & pill stand out
  });
  const shell = await page.$('#island-shell');
  const box = await shell.boundingBox();
  // Clip slightly wider than shell so ears are fully captured
  await page.screenshot({
    path: path.join(ARTIFACT_DIR, 'test-notch-ears.png'),
    clip: {
      x: Math.max(0, box.x - 30),
      y: 0,
      width: box.width + 60,
      height: box.height + 20
    }
  });
  console.log('Saved test-notch-ears.png');
  await browser.close();
}
test();
