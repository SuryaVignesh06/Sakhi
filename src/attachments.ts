import type { Attachment } from './PlusMenu';

/**
 * What the model is told about the files attached to a message.
 *
 * Paths first: in the desktop app every picked file and folder has one, and
 * with a path the agent can open, read, summarise or move the real thing
 * with its own tools. Small text files are also inlined, so a model that
 * cannot call tools still sees what was attached rather than just a name.
 */

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|scss|js|jsx|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|ini|toml|env|log)$/i;
const PER_FILE = 20_000;
const TOTAL = 60_000;

const kb = (n?: number) => (n === undefined ? '' : n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export async function describeAttachments(list: Attachment[]): Promise<string> {
  if (!list.length) return '';
  const lines: string[] = [];
  const bodies: string[] = [];
  let budget = TOTAL;

  for (const a of list) {
    if (a.kind === 'folder') {
      lines.push(`- Folder "${a.name}"${a.path ? ` at ${a.path}` : ''} — ${a.count ?? 0} files, ${kb(a.size)}`);
      continue;
    }
    if (a.text !== undefined) {
      lines.push(`- ${a.name}`);
      const t = a.text.slice(0, Math.min(PER_FILE, budget));
      budget -= t.length;
      if (t) bodies.push(`### ${a.name}\n\`\`\`\n${t}\n\`\`\``);
      continue;
    }
    lines.push(`- ${a.kind === 'image' ? 'Image' : 'File'} "${a.name}"${a.path ? ` at ${a.path}` : ''} — ${kb(a.size)}`);
    const textual = a.file && (a.file.type.startsWith('text/') || TEXT_EXT.test(a.name));
    if (textual && budget > 0 && (a.size ?? 0) <= PER_FILE * 4) {
      try {
        const t = (await a.file!.text()).slice(0, Math.min(PER_FILE, budget));
        budget -= t.length;
        if (t.trim()) bodies.push(`### ${a.name}\n\`\`\`\n${t}\n\`\`\``);
      } catch { /* unreadable: the path is still there */ }
    }
  }

  return [
    '',
    '---',
    'Attached by the user (use the paths with your file tools to open or read them):',
    ...lines,
    ...(bodies.length ? ['', ...bodies] : []),
  ].join('\n');
}
