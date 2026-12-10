// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pythonCommands } from '../../../sandbox/python-command';
import { fromCdn, packagesFor } from '../../../sandbox/python-runner';
import { PYODIDE_FILES } from '../../../sandbox/shell-protocol';
import { PYTHON_PACKAGES, withPythonPackages } from './python-packages';

const LOCK_TEXT = readFileSync('node_modules/pyodide/pyodide-lock.json', 'utf8');
const PYODIDE = JSON.parse(LOCK_TEXT) as { packages: Record<string, { name: string; depends: string[] }> };
const LOCK = JSON.parse(withPythonPackages(LOCK_TEXT, PYODIDE_FILES));
const ours = new Set(PYTHON_PACKAGES.map((p) => p.name));

describe('the Python packages the app ships', () => {
  it("are named and pinned as PyPI has them, and none is one of Pyodide's", () => {
    for (const p of PYTHON_PACKAGES) {
      expect(p.name).toBe(p.name.toLowerCase().replace(/[-_.]+/g, '-'));
      expect(p.file.toLowerCase().startsWith(`${p.name.replace(/-/g, '_')}-${p.version}-`)).toBe(true);
      expect(p.file).toMatch(/-none-any\.whl$/);
      expect(p.url).toBe(`${p.url.slice(0, p.url.lastIndexOf('/'))}/${p.file}`);
      expect(p.url.startsWith('https://files.pythonhosted.org/packages/')).toBe(true);
      expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(PYODIDE.packages[p.name]).toBeUndefined();
    }
  });

  it("are named in python3's summary, but et-xmlfile, which only openpyxl uses", () => {
    const { summary } = pythonCommands({} as Parameters<typeof pythonCommands>[0])[0]!;
    for (const p of PYTHON_PACKAGES) expect(summary.includes(p.name), p.name).toBe(p.name !== 'et-xmlfile');
  });

  it("depend on one another or on Pyodide's packages only, and are loaded with Pyodide's", () => {
    for (const p of PYTHON_PACKAGES) {
      for (const d of p.depends) expect(ours.has(d) || d in PYODIDE.packages, `${p.name} → ${d}`).toBe(true);
      for (const by of p.loadedWith ?? []) expect(by in PYODIDE.packages, `${p.name} with ${by}`).toBe(true);
    }
  });

  it("join Pyodide's lock file, their wheels among the files handed over, and are loaded when imported", () => {
    expect(LOCK.packages.openpyxl).toMatchObject({ file_name: `${PYODIDE_FILES}openpyxl-3.1.5-py2.py3-none-any.whl`, depends: ['et-xmlfile'] });
    expect(LOCK.packages.pandas.depends).toEqual([...PYODIDE.packages.pandas!.depends, 'openpyxl']);
    expect(packagesFor(LOCK, ['docx', 'pptx', 'pypdf', 'numpy'])).toEqual(['numpy', 'pypdf', 'python-docx', 'python-pptx']);
  });

  it("need Pyodide's CDN only for what they depend on of Pyodide's", () => {
    expect(fromCdn(LOCK, ['openpyxl', 'pypdf', 'tabulate', 'xlsxwriter'])).toEqual([]);
    expect(fromCdn(LOCK, ['python-docx'])).toEqual(['lxml', 'typing-extensions']);
    expect(fromCdn(LOCK, ['python-pptx'])).toEqual(['Pillow', 'lxml', 'typing-extensions']);
    expect(fromCdn(LOCK, ['seaborn'])).toContain('matplotlib');
    expect(fromCdn(LOCK, ['seaborn'])).not.toContain('seaborn');
  });
});
