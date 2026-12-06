// SPDX-License-Identifier: MIT
export function findCli({ override = '', path = '', home, prefix = '', nvmBin = '', scoop = '', homebrew = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'], executable }) {
  if (override) return override.startsWith('/') && executable(override) ? override : null;
  const scoopDir = scoop || `${home}/scoop`;
  const dirs = [...path.split(':').filter(Boolean), ...(prefix ? [`${prefix}/bin`] : []), nvmBin, `${home}/.npm-global/bin`, `${home}/.volta/bin`, `${scoopDir}/shims`, ...homebrew, `${home}/.local/bin`];
  return dirs.filter(dir => dir && dir.startsWith('/')).map(dir => `${dir}/usage-harbor`).find(file => executable(file)) || null;
}

export function refreshMinutes(value) {
  return [1, 3, 5, 15].includes(value) ? value : 5;
}
