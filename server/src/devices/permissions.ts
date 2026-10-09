/**
 * What a paired device is allowed to make this computer do.
 *
 * This is a separate axis from the existing autonomy setting in
 * tools/permissions.ts. That one answers "how much may Sakhi do without
 * asking me". This one answers "which capabilities has this particular phone
 * been granted at all" — a device with `screen: false` cannot ask for a
 * screenshot no matter how autonomous the assistant is allowed to be.
 *
 * Both gates apply, and the narrower one wins.
 */

export const SCOPES = [
  'browser', 'keyboard', 'mouse', 'screen', 'screenshot', 'apps', 'files', 'clipboard',
  'system', 'power', 'remote', 'media', 'security',
] as const;

export type Scope = (typeof SCOPES)[number];

export type ScopeGrants = Record<Scope, boolean>;

export const SCOPE_LABELS: Record<Scope, string> = {
  browser: 'Browser control',
  keyboard: 'Keyboard control',
  mouse: 'Mouse control',
  screen: 'Screen reading',
  screenshot: 'Screenshots',
  apps: 'Application launching',
  files: 'File access',
  clipboard: 'Clipboard access',
  system: 'System information',
  power: 'Power control',
  remote: 'Screen mirroring & control',
  media: 'Media playback control',
  security: 'Security controls',
};

/**
 * What a newly paired phone gets.
 *
 * `files` is off. Everything else here is visible and reversible — a browser
 * tab can be closed, a screenshot deleted — while file access reaches data the
 * user may not be able to get back, and nothing in the first-run experience
 * needs it. It is one toggle away for anyone who wants it.
 *
 * `power` is ON, which looks like the bolder choice and is not. Locking and
 * sleeping a computer from a phone is most of the point of pairing one, and
 * neither loses anything — the machine comes back exactly as it was. The two
 * that can lose unsaved work, restart and shut down, are classified high risk
 * and therefore always stop and ask on the phone first, whatever this switch
 * says. Compare `files`, where the worst outcome is a deleted document and no
 * prompt can give it back.
 */
export const DEFAULT_GRANTS: ScopeGrants = {
  browser: true,
  keyboard: true,
  mouse: true,
  screen: true,
  screenshot: true,
  apps: true,
  files: false,
  clipboard: true,
  system: true,
  power: true,
  /* `remote` is live screen mirroring plus mouse/keyboard control — the
     strongest capability here, since a phone with it can do anything the
     person sitting at the machine can. Off by default, like `files`, and
     switched on from the desktop only. */
  remote: false,
  /* `media` is play/pause/skip/volume for whatever is already playing. It
     changes nothing you cannot immediately change back, so it is on. */
  media: true,
  /* `security` lets this phone see Sakhi's trust state, lock it, start Guest
     Voice Mode and approve rules or waiting actions — the last three with the
     owner's PIN entered on the phone. Off by default, switched on only at
     the desktop (and, once a PIN exists, only with it). It is a separate
     thing from every scope above: mirroring the screen does not include it,
     and holding it grants no file, terminal or screen access. */
  security: false,
};

/**
 * Parses the JSON column into grants.
 *
 * An unknown or corrupt value yields the defaults rather than an empty set:
 * a device that cannot read its own permissions should behave like a new one,
 * not silently lose the ability to do anything with no explanation.
 * Unrecognised keys are dropped, so a scope removed from the product cannot be
 * resurrected by an old row.
 */
export function parseGrants(raw: string | null | undefined): ScopeGrants {
  const out = Object.fromEntries(SCOPES.map(s => [s, false])) as ScopeGrants;
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const s of SCOPES) {
      if (typeof parsed[s] === 'boolean') out[s] = parsed[s] as boolean;
    }
  } catch {
    /* Defaults. */
  }
  return out;
}

export function serialiseGrants(g: Partial<ScopeGrants>): string {
  const out: ScopeGrants = { ...DEFAULT_GRANTS };
  for (const s of SCOPES) if (typeof g[s] === 'boolean') out[s] = g[s]!;
  return JSON.stringify(out);
}

export function isScope(v: unknown): v is Scope {
  return typeof v === 'string' && (SCOPES as readonly string[]).includes(v);
}
