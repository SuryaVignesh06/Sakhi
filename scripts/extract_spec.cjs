const fs = require('fs');
const readline = require('readline');

async function extract() {
  const fileStream = fs.createReadStream('C:/Users/surya/.gemini/antigravity/brain/e6b85ec2-95d5-4113-b927-4b58e611e6ac/.system_generated/logs/transcript_full.jsonl');
  const rl = readline.createInterface({
    input: fileStream,
    crlfDelay: Infinity
  });

  for await (const line of rl) {
    if (line.includes('"step_index":960')) {
      const data = JSON.parse(line);
      fs.writeFileSync('C:/Users/surya/OneDrive/Desktop/Sakhi/docs/SPEC_V3.md', data.content);
      console.log('Successfully wrote docs/SPEC_V3.md, length:', data.content.length);
      break;
    }
  }
}

extract();
