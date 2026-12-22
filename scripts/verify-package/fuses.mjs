// The fuses Magnus.exe must have (audit F3). One list for electron-builder.json (tested) and for dist:verify (reads the exe).
// Names and indexes are those of @electron/fuses 1.8 (FuseV1Options). Values in the exe: 48 = disabled, 49 = enabled.

export const FUSE_OFF = 48;
export const FUSE_ON = 49;

export const EXPECTED_FUSES = [
  { key: 'runAsNode', name: 'RunAsNode', index: 0, enabled: false },
  { key: 'enableCookieEncryption', name: 'EnableCookieEncryption', index: 1, enabled: false, ownerDecision: true },
  { key: 'enableNodeOptionsEnvironmentVariable', name: 'EnableNodeOptionsEnvironmentVariable', index: 2, enabled: false },
  { key: 'enableNodeCliInspectArguments', name: 'EnableNodeCliInspectArguments', index: 3, enabled: false },
  { key: 'enableEmbeddedAsarIntegrityValidation', name: 'EnableEmbeddedAsarIntegrityValidation', index: 4, enabled: true },
  { key: 'onlyLoadAppFromAsar', name: 'OnlyLoadAppFromAsar', index: 5, enabled: true },
  { key: 'loadBrowserProcessSpecificV8Snapshot', name: 'LoadBrowserProcessSpecificV8Snapshot', index: 6, enabled: false },
  { key: 'grantFileProtocolExtraPrivileges', name: 'GrantFileProtocolExtraPrivileges', index: 7, enabled: false },
];

/** @param {Record<string, number>} wire result of getCurrentFuseWire (index to 48/49) */
export function findFuseProblems(wire) {
  const problems = [];
  for (const f of EXPECTED_FUSES) {
    const want = f.enabled ? FUSE_ON : FUSE_OFF;
    if (wire[f.index] !== want) problems.push(`fuse ${f.name} is not ${f.enabled ? 'enabled' : 'disabled'} in the exe`);
  }
  return problems;
}

/** @param {Record<string, unknown>} config the electronFuses object of electron-builder.json */
export function findConfigFuseProblems(config) {
  const problems = [];
  for (const f of EXPECTED_FUSES) {
    if (config?.[f.key] !== f.enabled) problems.push(`electronFuses.${f.key} must be ${f.enabled}`);
  }
  return problems;
}
