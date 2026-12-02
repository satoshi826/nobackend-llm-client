// Flows of skills: written, imported, run, made by a model, and the approvals of what a model changes in one
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { addVenice, composer, conversation, exportBackup, type Flow, importBackup, openSettings, samplePng, send, settled, until } from './helpers.ts';

export const skills: Flow = {
  name: 'skills',
  label: 'write a skill in Settings → Skills → choose it in the input box → it is sent with the message',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    await shot('skills tab');
    await page.getByRole('button', { name: 'New skill' }).click();
    const form = page.getByRole('group', { name: 'New skill' });
    await form.getByLabel('Name').fill('meeting-notes');
    await form.getByLabel('Description').fill('Turns rough meeting notes into decisions and to-dos.');
    await form.getByLabel('Instructions (Markdown)').fill('# Steps\n1. List the decisions\n2. List the to-dos with owners');
    await shot('new skill');
    await a11y('new skill');
    await form.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Edit meeting-notes' }).waitFor();
    await shot('skill saved');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: /meeting-notes/ }).click();
    await page.getByRole('button', { name: 'Skills: 1' }).waitFor();
    const message = 'Notes from today';
    await composer(page).fill(message);
    await shot('skill chosen');
    await page.getByRole('button', { name: 'Send' }).click();
    // The mock lists the skills sent with the message
    await page.locator('[data-message-id]').filter({ hasText: 'モック応答' }).getByText('指定スキル: meeting-notes').waitFor();
    await settled(page);
    await shot('answer with the skill');
  }
};

/** A zip as other tools write one: each entry deflated (the app inflates it in the browser) */
function deflatedZip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [entry, text] of Object.entries(entries)) {
    const name = Buffer.from(entry);
    const plain = Buffer.from(text);
    const packed = deflateRawSync(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(plain), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(plain), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(plain.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export const skillFiles: Flow = {
  name: 'skill-files',
  label: 'import a skill from a zip with a SKILL.md and files in folders → every file is shown before saving, a script\'s text read → the skill lists its files → a backup, restored after deleting everything, brings them back',
  async run({ page, url, a11y, shot, tmp }) {
    await conversation(page, url, 'A chat before the skill');
    await openSettings(page, 'Skills');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import from files' }).click();
    const zipFile = deflatedZip({
      'trip-planner/SKILL.md': '---\nname: trip-planner\ndescription: Plans trips day by day.\nlicense: MIT\n---\nRead reference/a.md, then run scripts/b.js.\n',
      'trip-planner/reference/a.md': '# Places\nKyoto',
      'trip-planner/scripts/b.js': 'export const days = 2;\n'
    });
    await (await chooser).setFiles({ name: 'trip-planner.zip', mimeType: 'application/zip', buffer: zipFile });
    const review = page.getByRole('dialog', { name: 'Import the skill "trip-planner"' });
    await review.getByText('Files (3, ').waitFor();
    await review.getByRole('button', { name: /^scripts\/b\.js/ }).click();
    await review.getByText('export const days = 2;').waitFor();
    await a11y('skill import review');
    await shot('skill import review');
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await review.waitFor({ state: 'detached' });
    const listed = async () => {
      await page.getByRole('button', { name: 'Edit trip-planner' }).click();
      const files = page.getByRole('region', { name: 'Files' });
      await files.getByRole('button', { name: 'Open reference/a.md' }).waitFor();
      await files.getByRole('button', { name: 'Open scripts/b.js' }).waitFor();
      return files;
    };
    await listed();
    await a11y('skill files');
    await shot('skill files');
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('tab', { name: 'Privacy and data' }).click();
    const file = join(tmp, 'backup.zip');
    await exportBackup(page, file);
    await page.getByRole('button', { name: 'Delete all data' }).click();
    const confirm = page.getByRole('alertdialog');
    await until('the confirmation field to be focused', () => confirm.getByRole('textbox').evaluate((e) => e === document.activeElement));
    await confirm.getByRole('textbox').fill('delete');
    await confirm.getByRole('button', { name: 'Delete everything' }).click();
    await page.getByText('Add your first provider').waitFor();
    await openSettings(page, 'Privacy and data');
    await importBackup(page, file);
    await page.getByRole('tab', { name: 'Skills' }).click();
    const files = await listed();
    await files.getByRole('button', { name: 'Open scripts/b.js' }).click();
    const text = page.getByRole('dialog', { name: 'scripts/b.js' }).getByRole('textbox');
    await until('the script\'s text', async () => (await text.inputValue()) === 'export const days = 2;\n');
  }
};

export const skillScripts: Flow = {
  name: 'skill-scripts',
  label: "import a skill zip with a script that reads its skill's data and writes a text and a png → a chat loads the skill, makes its working folder with a first file and runs the script (approved) → what it printed is shown → saving the files it wrote is asked, and both are saved in the working folder (the png listed with the images) → a script that prints, writes and never ends is always allowed → stopped after 10 s, what it printed is shown, nothing is offered for saving, and the setting shows Always allow → a script written as an ES module runs as Node runs it, reading the files saved in the working folder",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import from files' }).click();
    const zipFile = deflatedZip({
      'greeter/SKILL.md': '---\nname: greeter\ndescription: Greets someone with a line from its data.\n---\nRun scripts/hello.js with the name to greet.\n',
      'greeter/scripts/hello.js':
        "const fs = require('fs');\nconst path = require('path');\nconst data = JSON.parse(fs.readFileSync(path.join(__dirname, '../reference/data.json'), 'utf8'));\nconsole.log('Hello, ' + process.argv[2] + '! ' + data.greeting);\nfs.writeFileSync('out.txt', 'Greeted ' + process.argv[2] + '\\n');\n" +
        `fs.writeFileSync('badge.png', new Uint8Array([${[...samplePng()].join(',')}]));\n`,
      'greeter/scripts/loop.js': "console.log('Counting up');\nrequire('fs').writeFileSync('half.txt', 'half done');\nlet i = 0;\nwhile (true) i++;\n",
      // An ES module: imports by node: and relative specifiers, a JSON module, top-level await, import.meta
      'greeter/scripts/hello.mjs':
        "import { readdirSync, readFileSync } from 'node:fs';\nimport { shout } from './lib/shout.js';\nimport data from '../reference/data.json' with { type: 'json' };\n" +
        "const name = await Promise.resolve(process.argv[2]);\nconsole.log(shout(`hello, ${name}`), data.greeting, readdirSync(import.meta.dirname).length, 'scripts', readFileSync('out.txt', 'utf8').trim(), readFileSync('badge.png').length);\n",
      'greeter/scripts/lib/shout.js': 'export const shout = (s) => s.toUpperCase() + "!";\n',
      'greeter/reference/data.json': '{"greeting": "Nice to meet you."}'
    });
    await (await chooser).setFiles({ name: 'greeter.zip', mimeType: 'application/zip', buffer: zipFile });
    const review = page.getByRole('dialog', { name: 'Import the skill "greeter"' });
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await review.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Edit greeter' }).waitFor();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

    // The mock loads the skill named, then runs its script: asked by default, and it may be allowed always
    await send(page, 'greeter のスクリプトを実行して');
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.filter({ hasText: 'Runs in an isolated space, offline.' }).getByRole('button', { name: /\/skills\/greeter\/scripts\/hello\.js/ }).waitFor();
    await approval.getByRole('button', { name: 'Always allow' }).waitFor();
    await a11y('skill script approval');
    await shot('skill script approval');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    // It ran: what it printed shows while the files it wrote wait for the user
    const save = page.getByRole('group', { name: 'Save the files the script wrote' });
    await save.getByText('out.txt').waitFor();
    await page.getByText('Hello, world! Nice to meet you.').first().waitFor();
    await a11y('skill script save');
    await shot('skill script save');
    await save.getByText('badge.png').waitFor();
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('[data-message-id]').last().getByText('Saved in the working folder: "/user/greeter/out.txt" (new), "/user/greeter/badge.png" (new).').waitFor();
    await settled(page);
    await shot('skill script saved');
    // The png is kept as an image of the working folder
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('button', { name: /^Images & videos/ }).click();
    await page.getByRole('main').getByText('badge.png').waitFor();
    await page.getByRole('button', { name: /^All files/ }).click();
    await page.getByRole('tab', { name: 'Chats' }).click();

    // A script that never ends, allowed always: stopped by the time limit, with what it printed until then; what it
    // wrote is not offered
    await send(page, 'greeter の止まらないスクリプトを実行して');
    await approval.filter({ hasText: 'Runs in an isolated space, offline.' }).getByRole('button', { name: /\/skills\/greeter\/scripts\/loop\.js/ }).waitFor();
    await approval.getByRole('button', { name: 'Always allow' }).click();
    const looped = page.locator('[data-message-id]').last();
    await looped.getByText('Stopped after 10 seconds. The output is what it printed until then').waitFor({ timeout: 20_000 });
    await looped.getByText('Counting up').first().waitFor();
    await settled(page);
    if (await save.count()) throw new Error('A stopped script\'s files are offered for saving');
    await a11y('skill script stopped');
    await shot('skill script stopped');
    await openSettings(page, 'Running code');
    const allowed = await page.getByRole('combobox', { name: 'Let models run JavaScript' }).inputValue();
    if (allowed !== 'allow') throw new Error(`The JavaScript setting is ${allowed}, not allow`);
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    // An ES module runs too, as Node runs it, in the working folder with the files saved there
    await send(page, 'greeter のモジュールのスクリプトを実行して');
    await page.locator('[data-message-id]').last().getByText(`HELLO, WORLD! Nice to meet you. 4 scripts Greeted world ${samplePng().length}`).first().waitFor();
    await settled(page);
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').getByText('greeter', { exact: true }).click();
    await page.getByRole('main').getByText('out.txt').click();
    await page.getByText('Greeted world').waitFor();
  }
};

export const skillWrite: Flow = {
  name: 'skill-write',
  label: "with skill-creator, a model makes a skill by writing /skills/form-filler/SKILL.md and then its scripts/fill.js with write_file → each write is asked, with no Always allow, and the card shows the whole text → the model runs the script with run_javascript (approved) → what it printed is shown → the skill is in Settings → Skills",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: /skill-creator/ }).click();
    await page.keyboard.press('Escape');
    await send(page, 'スクリプト付きのスキルを作って');
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    // A write under /skills is asked every time: no Always allow, whatever the settings say
    await approval.getByText('/skills/form-filler/SKILL.md').first().waitFor();
    if (await approval.getByRole('button', { name: 'Always allow' }).count()) throw new Error('A write to a skill offers Always allow');
    await a11y('write a skill');
    await shot('write a skill');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await approval.getByText("console.log('Filled the form for ' + process.argv[2]);").first().waitFor();
    if (await approval.getByRole('button', { name: 'Always allow' }).count()) throw new Error('A write to a skill offers Always allow');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await approval.filter({ hasText: 'Runs in an isolated space, offline.' }).getByRole('button', { name: /\/skills\/form-filler\/scripts\/fill\.js/ }).waitFor();
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await page.locator('[data-message-id]').last().getByText('Filled the form for Ada').first().waitFor();
    await settled(page);
    await shot('written skill script run');
    await openSettings(page, 'Skills');
    await page.getByRole('button', { name: 'Edit form-filler' }).waitFor();
  }
};

export const approvalPlan: Flow = {
  name: 'approval-plan',
  label: "with a skill picked, file tools asked about change it → each card shows the change first and the call's arguments closed under View arguments: an edit of its script as a diff (run_javascript then runs the new version by its path, its card showing the file), a new file as all lines added, its SKILL.md with the description and the switch that change above the instructions' diff and the note that every conversation using it gets the change, a delete with the file's content, a copy into the skill and a move within it with where the file goes and bash's command line under it (a copy out of it is not asked about) → an edit that would break the SKILL.md is refused without asking → list_files \"/\" lists the working folder and the skills → inline code reads a working-folder file with fs, and with dom parses HTML → a file attached from the device is read and copied in by its /attachments/ path",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import from files' }).click();
    await (await chooser).setFiles({
      name: 'greeter.zip',
      mimeType: 'application/zip',
      buffer: deflatedZip({
        'greeter/SKILL.md': '---\nname: greeter\ndescription: Greets someone.\n---\nRun scripts/hello.js with the name to greet.\n',
        'greeter/scripts/hello.js': "const name = process.argv[2];\nconsole.log('Hello, ' + name + '!');\n",
        'greeter/reference/data.json': '{"greeting": "Nice to meet you."}'
      })
    });
    const review = page.getByRole('dialog', { name: 'Import the skill "greeter"' });
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await review.waitFor({ state: 'detached' });
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: /greeter/ }).click();
    await page.keyboard.press('Escape');

    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    const call = (tool: string, args: object) => send(page, `#call ${tool} ${JSON.stringify(args)}`);
    const diff = approval.getByLabel('Changes');
    const run = async () => {
      await approval.getByRole('button', { name: 'Run', exact: true }).click();
      await approval.waitFor({ state: 'detached' });
      await settled(page);
    };
    // An edit of the skill's script: its diff, and the arguments only once opened
    await call('edit_file', { path: '/skills/greeter/scripts/hello.js', old_string: "console.log('Hello, ' + name + '!');", new_string: "console.log('Hello, ' + name + '! Nice to meet you.');" });
    await diff.getByText("- console.log('Hello, ' + name + '!');").waitFor();
    await diff.getByText("+ console.log('Hello, ' + name + '! Nice to meet you.');").waitFor();
    await approval.getByText('This changes the skill "greeter" for every conversation that uses it.').waitFor();
    if (await approval.getByText('"old_string"').count()) throw new Error('The arguments show before they are opened');
    await a11y('approval with a diff');
    await shot('edit a skill script');
    await approval.getByRole('button', { name: 'View arguments' }).click();
    await approval.getByText('"old_string"').waitFor();
    await shot('arguments opened');
    await run();
    // run_javascript runs the script by its path as it is now: its card shows the file, its new text one press away
    await call('run_javascript', { path: '/skills/greeter/scripts/hello.js', args: ['Ada'] });
    await approval.getByRole('button', { name: /scripts\/hello\.js/ }).click();
    await approval.getByText("console.log('Hello, ' + name + '! Nice to meet you.');").waitFor();
    await shot('run a skill script by its path');
    await run();
    await page.locator('[data-message-id]').last().getByText('Hello, Ada! Nice to meet you.').first().waitFor();
    // A new file: every line added
    await call('write_file', { path: '/skills/greeter/reference/notes.md', content: '# Notes\n\n- Greet by name.\n- Keep it short.\n' });
    await approval.getByText('/skills/greeter/reference/notes.md').waitFor();
    await approval.getByText('Added', { exact: true }).waitFor();
    await diff.getByText('+ - Keep it short.').waitFor();
    await shot('write a new file');
    await run();
    // Its SKILL.md: the description and the switch that change, above the instructions' diff
    await call('write_file', {
      path: '/skills/greeter/SKILL.md',
      content: '---\nname: greeter\ndescription: Greets someone by name, with a line from its data.\ndisable-model-invocation: true\n---\nRun scripts/hello.js with the name to greet.\nThen read reference/notes.md.\n'
    });
    await approval.getByText('Greets someone by name, with a line from its data.').waitFor();
    await approval.getByText('Let models use it when needed').waitFor();
    await diff.getByText('+ Then read reference/notes.md.').waitFor();
    await shot('change a SKILL.md');
    await run();
    // An edit that would break it: refused before anyone is asked
    await call('edit_file', { path: '/skills/greeter/SKILL.md', old_string: 'name: greeter', new_string: 'name: welcomer' });
    const refused = page.locator('[data-message-id]').last();
    await refused.getByText('must be its folder\'s name').first().waitFor();
    await settled(page);
    if (await approval.count()) throw new Error('A change that breaks a SKILL.md was asked about');
    await shot('invalid SKILL.md refused');
    // A delete: the file, its content one press away
    await call('bash', { command: 'rm /skills/greeter/reference/notes.md' });
    await approval.getByText('Removed', { exact: true }).waitFor();
    await approval.getByRole('button', { name: /reference\/notes\.md/ }).click();
    await approval.getByText('- Greet by name.').waitFor();
    await approval.getByRole('button', { name: 'Run', exact: true }).scrollIntoViewIfNeeded();
    await shot('delete a file');
    await run();
    // A copy out of the skill into a new working folder changes no skill: not asked about
    await call('bash', { command: 'mkdir /user/greeter-work && cp /skills/greeter/scripts/hello.js /user/greeter-work/' });
    await page.locator('[data-message-id]').last().getByText(/^結果: \[saved: 1 folder made, 1 file made\]/).first().waitFor();
    await settled(page);
    if (await approval.count()) throw new Error('A copy out of a skill was asked about');
    // A copy into the skill, and a move within it: where the file goes, and under it the command line
    await call('bash', { command: 'cp hello.js /skills/greeter/scripts/hello-copy.js' });
    await approval.getByText('Copy to', { exact: true }).waitFor();
    await approval.getByText('/skills/greeter/scripts/hello-copy.js', { exact: true }).waitFor();
    await approval.getByText('cp hello.js /skills/greeter/scripts/hello-copy.js', { exact: true }).waitFor();
    await shot('copy a file');
    await run();
    await call('bash', { command: 'mkdir /skills/greeter/data && mv /skills/greeter/reference/data.json /skills/greeter/data/greeting.json' });
    await approval.getByText('/skills/greeter/data/greeting.json', { exact: true }).waitFor();
    await shot('move a file');
    await run();
    // ls lists the places file tools reach: the working folder the copy made, and the skills
    const answered = () => page.locator('[data-message-id]').last();
    await call('bash', { command: 'ls / /user' });
    await answered().getByText(/attachments\s+skills\s+tmp\s+user/).first().waitFor();
    await answered().getByText(/greeter-work/).first().waitFor();
    await settled(page);
    // Code given inline reads the working folder's files with fs, where it starts
    await call('run_javascript', { code: "const fs = require('fs');\nconsole.log('lines:', fs.readFileSync('hello.js', 'utf8').split('\\n').length);" });
    await run();
    await answered().getByText('lines: 3').first().waitFor();
    // With dom it runs on the sandbox page, where DOMParser parses HTML
    await call('run_javascript', { code: "console.log('parsed:', new DOMParser().parseFromString('<p>from the DOM</p>', 'text/html').querySelector('p').textContent);", dom: true });
    await run();
    await answered().getByText('parsed: from the DOM').first().waitFor();
    // A file attached from the device is at /attachments/, read and copied into the working folder by that path
    const chooser2 = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach' }).click();
    await page.getByRole('menuitem', { name: 'From this device…' }).click();
    await (await chooser2).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('An attached note\n') });
    await page.getByRole('button', { name: 'Remove notes.txt' }).locator('xpath=..').getByText(/\d+ B/).waitFor();
    await send(page, '添付します');
    await settled(page);
    await call('read_file', { path: '/attachments/notes.txt' });
    await answered().getByText(/<file name="\/attachments\/notes\.txt">/).first().waitFor();
    await settled(page);
    // A copy into the working folder is allowed by default, as other working-folder changes are
    await call('bash', { command: 'cp /attachments/notes.txt notes.txt' });
    await answered().getByText(/^結果: \[saved: 1 file made\]/).first().waitFor();
  }
};
