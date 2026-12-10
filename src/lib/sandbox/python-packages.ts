// The Python packages the app ships for python3, beside Pyodide's own: pure-Python wheels from PyPI, each pinned by
// its version and sha256 (the latest release at least 3 days old when it was chosen). A build takes each from `url`
// once, checks it and serves it among the app's own files (vite.config.ts pythonPackagesPlugin); the app hands one to
// the sandbox only when a Python loads it. To Pyodide they are packages of its lock file like its own (withPythonPackages),
// loaded when the code imports them; what they need beyond these is Pyodide's (`depends`).
// With .ts: scripts run this file on Node as it is
import { isRecord } from '../parse.ts';

export interface PythonPackage {
  /** Its name in the lock file: PyPI's, normalized (lower case, words joined by '-') */
  name: string;
  version: string;
  /** The wheel's file name, its address on PyPI, and its sha256 */
  file: string;
  url: string;
  sha256: string;
  /** The top-level modules it gives */
  imports: string[];
  /** What it needs, by the names of the lock file */
  depends: string[];
  /** Pyodide's packages it is loaded with: they import it only when asked to, which finds no import in the code */
  loadedWith?: string[];
  /** Its license (SPDX) */
  license: string;
}

export const PYTHON_PACKAGES: readonly PythonPackage[] = [
  {
    name: 'et-xmlfile',
    version: '2.0.0',
    file: 'et_xmlfile-2.0.0-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl',
    sha256: '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa',
    imports: ['et_xmlfile'],
    depends: [],
    // With code of Python's standard library in it
    license: 'MIT AND PSF-2.0'
  },
  {
    name: 'openpyxl',
    version: '3.1.5',
    file: 'openpyxl-3.1.5-py2.py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl',
    sha256: '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2',
    imports: ['openpyxl'],
    depends: ['et-xmlfile'],
    // pandas reads and writes .xlsx with it
    loadedWith: ['pandas'],
    license: 'MIT'
  },
  {
    name: 'xlsxwriter',
    version: '3.3.5',
    file: 'xlsxwriter-3.3.5-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/a8/30/c896baec721610b0c594ff3660387c21227c8fa0ed05610cae036c90447e/xlsxwriter-3.3.5-py3-none-any.whl',
    sha256: '655bd84020f3edbff5b5b6bd188d0b9865064c999aafccdae63e44d3f9dadf7e',
    imports: ['xlsxwriter'],
    depends: [],
    license: 'BSD-2-Clause'
  },
  {
    name: 'seaborn',
    version: '0.13.2',
    file: 'seaborn-0.13.2-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/83/11/00d3c3dfc25ad54e731d91449895a79e4bf2384dc3ac01809010ba88f6d5/seaborn-0.13.2-py3-none-any.whl',
    sha256: '636f8336facf092165e27924f223d3c62ca560b1f2bb5dff7ab7fad265361987',
    imports: ['seaborn'],
    depends: ['numpy', 'pandas', 'matplotlib'],
    license: 'BSD-3-Clause'
  },
  {
    name: 'python-docx',
    version: '1.2.0',
    file: 'python_docx-1.2.0-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/d0/00/1e03a4989fa5795da308cd774f05b704ace555a70f9bf9d3be057b680bcf/python_docx-1.2.0-py3-none-any.whl',
    sha256: '3fd478f3250fbbbfd3b94fe1e985955737c145627498896a8a6bf81f4baf66c7',
    imports: ['docx'],
    depends: ['lxml', 'typing-extensions'],
    license: 'MIT'
  },
  {
    name: 'python-pptx',
    version: '1.0.2',
    file: 'python_pptx-1.0.2-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/d9/4f/00be2196329ebbff56ce564aa94efb0fbc828d00de250b1980de1a34ab49/python_pptx-1.0.2-py3-none-any.whl',
    sha256: '160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba',
    imports: ['pptx'],
    depends: ['pillow', 'xlsxwriter', 'lxml', 'typing-extensions'],
    license: 'MIT'
  },
  {
    name: 'pypdf',
    version: '7.2.0',
    file: 'pypdf-7.2.0-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/9d/b5/36b52010264f40f35fcd469f62586c0d88753c16682f2e156c42347f884b/pypdf-7.2.0-py3-none-any.whl',
    sha256: '5edb9b033dd55cecead9303370e6854c1a3b979669bde1c46024cde0228405b1',
    imports: ['pypdf'],
    depends: [],
    license: 'BSD-3-Clause'
  },
  {
    name: 'tabulate',
    version: '0.10.0',
    file: 'tabulate-0.10.0-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/99/55/db07de81b5c630da5cbf5c7df646580ca26dfaefa593667fc6f2fe016d2e/tabulate-0.10.0-py3-none-any.whl',
    sha256: 'f0b0622e567335c8fabaaa659f1b33bcb6ddfe2e496071b743aa113f8774f2d3',
    imports: ['tabulate'],
    depends: [],
    license: 'MIT'
  }
];

/** An entry of Pyodide's lock file, as these packages are written in it */
interface LockEntry {
  name: string;
  version: string;
  file_name: string;
  install_dir: 'site';
  sha256: string;
  package_type: 'package';
  imports: string[];
  depends: string[];
  unvendored_tests: false;
}

/**
 * Pyodide's lock file (its text) with these packages added, each wheel at `base` followed by its file name (where the
 * Python worker answers it from the app's files), and each one among what the packages it is loaded with depend on
 */
export function withPythonPackages(lockText: string, base: string): string {
  // Only packages is read; the rest of the lock file is passed on as it is
  const lock: unknown = JSON.parse(lockText);
  if (!isRecord(lock) || !isRecord(lock.packages)) throw new Error('Pyodide’s lock file lists no packages');
  const packages = lock.packages;
  for (const p of PYTHON_PACKAGES) {
    const entry: LockEntry = { name: p.name, version: p.version, file_name: `${base}${p.file}`, install_dir: 'site', sha256: p.sha256, package_type: 'package', imports: p.imports, depends: p.depends, unvendored_tests: false };
    packages[p.name] = entry;
    for (const by of p.loadedWith ?? []) {
      const loader = packages[by];
      const depends: unknown = isRecord(loader) ? loader.depends : undefined;
      if (!isRecord(loader) || !Array.isArray(depends)) throw new Error(`${by} is not in Pyodide’s lock file`);
      loader.depends = depends.concat(p.name);
    }
  }
  return JSON.stringify(lock);
}
