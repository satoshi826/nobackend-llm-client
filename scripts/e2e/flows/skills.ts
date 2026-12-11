// Flows of skills: their scripts run, and the approvals of what a model changes in one
import { addVenice, deflatedZip, type Flow, openFilesTab, openSettings, pickFiles, previewLayer, samplePng, send, settled } from './helpers.ts';

export const skillScripts: Flow = {
  name: 'skill-scripts',
  label: "import a skill zip with a script that reads its skill's data and writes a text and a png → a chat loads the skill, makes its working folder with a first file and runs the script (approved) → what it printed is shown → saving the files it wrote is asked, and both are saved with Always save in the working folder (the png listed with the images), which turns on saving them without asking in Settings → Running code → a script that prints, writes and never ends is always allowed → stopped after 10 s, what it printed is shown, nothing is offered for saving, and the setting shows Always allow → a script written as an ES module runs as Node runs it, reading the files saved in the working folder",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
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
    await pickFiles(page, () => page.getByRole('button', { name: 'Import from files' }).click(), { name: 'greeter.zip', mimeType: 'application/zip', buffer: zipFile });
    const review = page.getByRole('dialog', { name: 'Import the skill "greeter"' });
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await review.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Edit greeter' }).waitFor();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

    // The mock loads the skill named, then runs its script: asked by default, and it may be allowed always
    await send(page, 'greeter のスクリプトを実行して');
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.filter({ hasText: 'Runs in an isolated space that can reach only the sites you allow.' }).getByRole('button', { name: /\/skills\/greeter\/scripts\/hello\.js/ }).waitFor();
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
    await save.getByRole('button', { name: 'Always save', exact: true }).click();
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
    await approval.filter({ hasText: 'Runs in an isolated space that can reach only the sites you allow.' }).getByRole('button', { name: /\/skills\/greeter\/scripts\/loop\.js/ }).waitFor();
    await approval.getByRole('button', { name: 'Always allow' }).click();
    const looped = page.locator('[data-message-id]').last();
    await looped.getByText('Stopped after 10 seconds. The output is what it printed until then').waitFor({ timeout: 20_000 });
    await looped.getByText('Counting up').first().waitFor();
    await settled(page);
    if (await save.count()) throw new Error('A stopped script\'s files are offered for saving');
    await a11y('skill script stopped');
    await shot('skill script stopped');
    await openSettings(page, 'Running code');
    const allowed = await page.getByRole('combobox', { name: 'Let models run code (JavaScript, Python)' }).inputValue();
    if (allowed !== 'allow') throw new Error(`The JavaScript setting is ${allowed}, not allow`);
    if (!(await page.getByRole('switch', { name: /^Save the files JavaScript writes without asking/ }).isChecked())) throw new Error('Always save did not turn on saving without asking');
    await a11y('running code settings');
    await shot('running code settings');
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    // An ES module runs too, as Node runs it, in the working folder with the files saved there
    await send(page, 'greeter のモジュールのスクリプトを実行して');
    await page.locator('[data-message-id]').last().getByText(`HELLO, WORLD! Nice to meet you. 4 scripts Greeted world ${samplePng().length}`).first().waitFor();
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('greeter', { exact: true }).click();
    await page.getByRole('main').getByText('out.txt').click();
    await previewLayer(page).getByText('Greeted world').waitFor();
  }
};

export const approvalPlan: Flow = {
  name: 'approval-plan',
  label: "with a skill picked, file tools asked about change it → each card shows the change first and the call's arguments closed under View arguments: an edit of its script as a diff (run_javascript then runs the new version by its path, its card showing the file), a new file as all lines added, its SKILL.md with the description and the switch that change above the instructions' diff and the note that every conversation using it gets the change, a delete with the file's content, a copy into the skill and a move within it with where the file goes and bash's command line under it (a copy out of it is not asked about) → an edit that would break the SKILL.md is refused without asking → ls / lists the working folder and the skills → inline code reads a working-folder file with fs, and with dom parses HTML → a file attached from the device is read and copied in by its /attachments/ path",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    await pickFiles(page, () => page.getByRole('button', { name: 'Import from files' }).click(), {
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
    await pickFiles(page, async () => {
      await page.getByRole('button', { name: 'Attach', exact: true }).click();
      await page.getByRole('menuitem', { name: 'From this device…' }).click();
    }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('An attached note\n') });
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
