// SPDX-License-Identifier: MIT
export function findCli({ override = '', path = '', home, prefix = '', scoop = '', homebrew = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'], executable }) {
  if (override) return executable(override) ? override : null;
  const dirs = [...path.split(':').filter(Boolean), ...(prefix ? [`${prefix}/bin`] : []), `${scoop || `${home}/scoop`}/shims`, ...homebrew, `${home}/.local/bin`];
  return dirs.map(dir => `${dir}/usage-harbor`).find(executable) || null;
}

export function refreshMinutes(value) {
  return [1, 3, 5, 15].includes(value) ? value : 5;
}
