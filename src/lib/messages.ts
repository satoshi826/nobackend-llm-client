// Texts of the files at the top of lib (model-path.ts: why a model's path names no file it may use; paths.ts: a path too long)
import { defineMessages } from './i18n';

export const t = defineMessages(
  {
    'modelPath.noPath': 'ファイルのパスがありません。/user/… か /skills/<スキル名>/… のパスか、作業フォルダからの相対パスを指定してください。',
    'modelPath.outside': '「{path}」はファイルツールが扱える場所ではありません。この会話のファイルは {dir}…（相対パスはここから）、スキルは /skills/<スキル名>/… で指定してください。',
    'modelPath.outsideNoFolder': '「{path}」はファイルツールが扱える場所ではありません。スキルは /skills/<スキル名>/… で指定してください。この会話にはまだ作業フォルダがなく、最初のファイルを /user/<フォルダ名>/<パス> に書き込むかコピーするか取得するとできます。',
    'modelPath.noFolder': 'この会話にはまだ作業フォルダがありません。最初のファイルを /user/<フォルダ名>/<パス> に書き込むかコピーするか取得すると、そのフォルダができます。フォルダ名は中のファイルではなく、作るものの名前にしてください（小文字の英単語をハイフンでつないだもの。例: /user/<作るもの>/index.html、/user/<作るもの>/vendor/<ライブラリのファイル>）。',
    'modelPath.otherFolder': '「{path}」はこの会話の作業フォルダの外です。ファイルツールが扱えるのは {dir}… だけです（相対パスはここから）。',
    'modelPath.folder': '「{path}」はファイルではなくフォルダです。中のファイルは list_files にパターン「{pattern}」を渡すと一覧できます。',
    'modelPath.escapes': '「{path}」に「..」かドライブ名が含まれています。/user/… か /skills/<スキル名>/… の中のパスを、これらを使わずに指定してください。',
    'modelPath.unknownSkill': 'スキル「{name}」はありません。使えるスキル: {names}',
    'modelPath.noSkills': 'スキル「{name}」はありません。使えるスキルはありません。',
    'modelPath.newSkill': 'スキル「{name}」はまだありません。先に /skills/{name}/SKILL.md を書くと、スキルができます。',
    'modelPath.builtin': '「{name}」は組み込みスキルなので、変更も削除もできません。新しいスキルにするなら別の名前にしてください。',
    'modelPath.badName': '「{name}」はスキルのフォルダ名にできません。{problem}',
    'modelPath.deleteSkill': 'スキルを削除できるのはユーザーだけです（設定 → スキル）。delete_file で消せるのは、スキルの SKILL.md とフォルダ以外のファイルです。',
    'modelPath.attachmentReadOnly': '「{path}」は作業フォルダの外にあるこの会話のファイルで、読むだけです。変えるなら、move_file に copy: true を付けて作業フォルダに複製し、複製を変えてください。',
    'modelPath.noAttachment': '「{path}」はありません。list_files にパターン「{pattern}」を渡すと、作業フォルダの外にあるこの会話のファイルを一覧できます。',
    'modelPath.noAttachments': '「{path}」はありません。この会話には、作業フォルダの外にあるファイルがありません。',
    'modelPath.attachmentStays': '「{path}」は読むだけのファイルなので、移動できません。move_file に copy: true を付けて作業フォルダに複製してください。',
    'paths.tooLong': '「{path}」はフォルダが深すぎるか、パスが長すぎます。フォルダは {folders} 段、パスは {max} 文字までになるよう、短い名前にしてください。'
  },
  {
    en: {
      'modelPath.noPath': 'No path given. Name the file as /user/… or /skills/<name>/…, or by its path relative to the working folder.',
      'modelPath.outside': '"{path}" is not a place file tools reach. This conversation\'s files are at {dir}… (a relative path starts there), and each skill is at /skills/<name>/….',
      'modelPath.outsideNoFolder': '"{path}" is not a place file tools reach. Each skill is at /skills/<name>/…; this conversation has no working folder yet: write, copy or fetch its first file into /user/<folder>/<path> to make it.',
      'modelPath.noFolder': 'This conversation has no working folder yet: write, copy or fetch its first file into /user/<folder>/<path> to make it, naming <folder> after what you are making, not after a file in it (a few lowercase words joined by hyphens, e.g. /user/<what-you-make>/index.html, /user/<what-you-make>/vendor/<library file>).',
      'modelPath.otherFolder': '"{path}" is outside this conversation\'s working folder: file tools reach only {dir}… (a relative path starts there).',
      'modelPath.folder': '"{path}" is a folder, not a file: list_files with the pattern "{pattern}" lists its files.',
      'modelPath.escapes': '"{path}" has a ".." or drive-letter part: name the file by its path in /user/… or /skills/<name>/…, without them.',
      'modelPath.unknownSkill': 'There is no skill "{name}". Available skills: {names}',
      'modelPath.noSkills': 'There is no skill "{name}", and no skills are available.',
      'modelPath.newSkill': 'There is no skill "{name}" yet: write /skills/{name}/SKILL.md first, which makes it.',
      'modelPath.builtin': '"{name}" is a built-in skill, so it can\'t be changed or deleted. A new skill needs another name.',
      'modelPath.badName': '"{name}" can\'t be the folder name of a skill. {problem}',
      'modelPath.deleteSkill': 'Only the user deletes a skill, in Settings → Skills: delete_file removes a skill\'s files other than its SKILL.md, not the skill or its folder.',
      'modelPath.attachmentReadOnly': '"{path}" is a file of this conversation outside its working folder, read-only: to change it, copy it into the working folder with move_file and copy: true, and change the copy.',
      'modelPath.noAttachment': 'There is no "{path}": list_files with the pattern "{pattern}" lists this conversation\'s files outside its working folder.',
      'modelPath.noAttachments': 'There is no "{path}": this conversation has no files outside its working folder.',
      'modelPath.attachmentStays': '"{path}" is read-only, so it can\'t be moved: copy it into the working folder with move_file and copy: true.'
,
      'paths.tooLong': '"{path}" is too deep or too long. Use a shorter name, so the path has at most {folders} folders and {max} characters.'
    },
    zh: {
      'modelPath.noPath': '没有文件路径。请使用 /user/… 或 /skills/<技能名>/… 的路径，或相对于工作文件夹的路径。',
      'modelPath.outside': '“{path}”不是文件工具可以访问的位置。此对话的文件在 {dir}…（相对路径从这里开始），技能在 /skills/<技能名>/…。',
      'modelPath.outsideNoFolder': '“{path}”不是文件工具可以访问的位置。技能在 /skills/<技能名>/…。此对话还没有工作文件夹，把第一个文件写入、复制或获取到 /user/<文件夹名>/<路径> 即可创建。',
      'modelPath.noFolder': '此对话还没有工作文件夹。把第一个文件写入、复制或获取到 /user/<文件夹名>/<路径> 即可创建该文件夹。请以要做的东西命名，而不是以其中的文件命名（用连字符连接的小写英文单词，例如 /user/<要做的东西>/index.html、/user/<要做的东西>/vendor/<库文件>）。',
      'modelPath.otherFolder': '“{path}”在此对话的工作文件夹之外。文件工具只能访问 {dir}…（相对路径从这里开始）。',
      'modelPath.folder': '“{path}”是文件夹，不是文件。用 list_files 并传入模式“{pattern}”可以列出其中的文件。',
      'modelPath.escapes': '“{path}”包含“..”或驱动器名。请使用 /user/… 或 /skills/<技能名>/… 中不含这些部分的路径。',
      'modelPath.unknownSkill': '没有技能“{name}”。可用的技能：{names}',
      'modelPath.noSkills': '没有技能“{name}”，也没有可用的技能。',
      'modelPath.newSkill': '还没有技能“{name}”。请先写入 /skills/{name}/SKILL.md，即可创建该技能。',
      'modelPath.builtin': '“{name}”是内置技能，无法修改或删除。新技能请使用其他名称。',
      'modelPath.badName': '“{name}”不能用作技能的文件夹名。{problem}',
      'modelPath.deleteSkill': '只有用户可以删除技能（设置 → 技能）。delete_file 只能删除技能中 SKILL.md 以外的文件，不能删除技能本身或其文件夹。',
      'modelPath.attachmentReadOnly': '“{path}”是此对话在工作文件夹之外的文件，只能读取。要修改，请用 move_file 并加上 copy: true 把它复制到工作文件夹，再修改副本。',
      'modelPath.noAttachment': '没有“{path}”。用 list_files 并传入模式“{pattern}”可以列出此对话在工作文件夹之外的文件。',
      'modelPath.noAttachments': '没有“{path}”。此对话在工作文件夹之外没有文件。',
      'modelPath.attachmentStays': '“{path}”是只读文件，无法移动。请用 move_file 并加上 copy: true 把它复制到工作文件夹。'
,
      'paths.tooLong': '“{path}”层级太深或路径太长。请使用更短的名称，使文件夹不超过 {folders} 层、路径不超过 {max} 个字符。'
    }
  }
);
