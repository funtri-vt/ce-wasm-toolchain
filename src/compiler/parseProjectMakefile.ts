export interface ProjectConfig {
  name: string;
  icon?: string;
  description?: string;
  compressed: boolean;
  cflags: string[];
  cxxflags: string[];
  extraSources: string[];
}

export function parseProjectMakefile(makefileText?: string): ProjectConfig {
  const vars: Record<string, string> = {};

  if (makefileText) {
    for (const rawLine of makefileText.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      const match = line.match(/^([A-Z0-9_]+)\s*[:+?]?=\s*(.*)$/);
      if (!match) continue;
      const [, key, val] = match;
      vars[key] = line.includes('+=') && vars[key] ? `${vars[key]} ${val}` : val.trim();
    }
  }

  const splitFlags = (val?: string) => (val ? val.split(/\s+/).filter(Boolean) : []);

  return {
    name: (vars.NAME || 'DEMO').slice(0, 8).toUpperCase(),
    icon: vars.ICON,
    description: vars.DESCRIPTION,
    compressed: (vars.COMPRESSED || 'NO').toUpperCase() === 'YES',
    cflags: splitFlags(vars.CFLAGS),
    cxxflags: splitFlags(vars.CXXFLAGS),
    extraSources: splitFlags(vars.EXTRA_SOURCES),
  };
}