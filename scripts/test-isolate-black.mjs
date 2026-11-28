import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    document.body.style.backgroundColor = 'transparent';
    document.documentElement.style.backgroundColor = 'transparent';
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(1000);
  
  // Let's hide elements one by one or set backgrounds to transparent to isolate where black comes from!
  const results = await page.evaluate(() => {
    // Check background colors of parents
    const b = document.body;
    const vp = document.getElementById('viewport');
    const wrap = document.getElementById('shell-wrapper');
    const shell = document.getElementById('island-shell');
    const content = document.getElementById('shell-content');
    const pane = document.getElementById('siri-pill');
    
    return {
      body: { bg: getComputedStyle(b).backgroundColor },
      viewport: { bg: getComputedStyle(vp).backgroundColor },
      wrap: { bg: getComputedStyle(wrap).backgroundColor },
      shell: {
        bg: getComputedStyle(shell).backgroundColor,
        overflow: getComputedStyle(shell).overflow,
        borderRadius: getComputedStyle(shell).borderRadius,
        clipPath: getComputedStyle(shell).clipPath
      },
      content: {
        bg: getComputedStyle(content).backgroundColor,
        overflow: getComputedStyle(content).overflow,
        borderRadius: getComputedStyle(content).borderRadius
      },
      pane: {
        bg: getComputedStyle(pane).backgroundColor,
        borderRadius: getComputedStyle(pane).borderRadius,
        boxShadow: getComputedStyle(pane).boxShadow
      }
    };
  });
  console.log(JSON.stringify(results, null, 2));

  // Now, let's set shell background to transparent and see if the black corner disappears!
  await page.evaluate(() => {
    document.getElementById('island-shell').style.setProperty('background', 'transparent', 'important');
    document.getElementById('island-shell').style.setProperty('background-color', 'transparent', 'important');
  });
  const shell = await page.$('#island-shell');
  await shell.screenshot({ path: 'test_shell_transparent_bg.png', omitBackground: true });
  console.log('Saved test_shell_transparent_bg.png');
  await browser.close();
}
main();
