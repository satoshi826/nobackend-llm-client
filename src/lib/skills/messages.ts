// Texts of lib/skills (validation errors and the built-in skills' descriptions; their bodies are builtin-bodies.ts).
// The built-in skills are translated: the user reads them in the Skills tab too
import { defineMessages } from '../i18n';

export const t = defineMessages(
  {
    // ---- Validation ----
    'validate.nameRequired': '名前を入れてください。',
    'validate.nameFormat': '名前は半角の小文字・数字・ハイフンで、{max} 文字以内にしてください（例: code-review）。',
    'validate.descriptionRequired': '説明を入れてください。モデルはこの説明を見て、使うかどうかを決めます。',
    'validate.descriptionTooLong': '説明は {max} 文字以内にしてください。',
    'validate.bodyRequired': '指示の本文を入れてください。',
    'validate.bodyTooLong': '本文が長すぎます。{max} 文字以内にしてください。',
    'parse.noFrontmatter': '先頭に「---」で囲んだ name と description がありません。SKILL.md の形式で書いてください。',
    'validate.nameIsFolder': '{md} の name（{name}）は、フォルダ名と同じ「{folder}」にしてください。スキルの名前を変えられるのはユーザーだけです（設定 → スキル）。',

    // ---- A skill's files, and skills brought in ----
    'files.escapes': '「{path}」はスキルのフォルダの外を指しています。フォルダの中のパスにしてください。',
    'files.noPath': 'ファイルのパスがありません。',
    'files.tooDeep': '「{path}」はフォルダが深すぎるか、長すぎます。フォルダは {folders} 段、パスは {max} 文字までにしてください。',
    'files.tooMany': 'ファイルが多すぎます。1 つのスキルに {max} 個までにしてください。',
    'files.tooBig': '「{path}」が大きすぎます。1 つのファイルは {max} までにしてください。',
    'files.totalTooBig': 'ファイルの合計が大きすぎます。1 つのスキルで {max} までにしてください。',
    'files.reserved': 'SKILL.md はスキルの本文なので、フォルダの一番上にはファイルとして置けません。',
    'files.twice': '「{path}」が 2 つあります。どちらかの名前を変えてください。',
    'files.fileIsFolder': '「{path}」はファイルなので、フォルダとしては使えません。',
    'package.error': '{name}: {error}',
    'package.badZip': 'zip ファイルとして読めませんでした。壊れていないか確かめてください。',
    'package.noSkillMd': 'SKILL.md がありません。スキルのフォルダには SKILL.md を入れてください。',
    'package.skillMdTooBig': 'SKILL.md が大きすぎます（上限 {max}）。',

    // ---- Built-in skill: skill-creator ----
    'creator.description': '新しいスキルを作る・既存のスキルを直すときに使う。「この手順をスキルにして」「スキルを作って」「〇〇のスキルを直して」と頼まれたとき。',

    // ---- Built-in skill: page-api (offered with the page API on) ----
    'pageApi.description': 'モデルを使うページ（会話するキャラクター、文章を作るツールなど）や、自分のファイルを読み書きするページを作るときに使う。ページから window.nbl でモデルとサイトのファイルを使える。',

    // ---- Built-in skill: 3d ----
    '3d.description': '3D のモデルやシーンのファイル（.glb、.gltf）を作る・直すときに使う。1 つのモデル、製品の写真、部屋、画像に合わせたモデルなど。ユーザーがシーンエディタで同じファイルを直せるようにするための決まりと、作り方、確かめ方、描き方。',
  },
  {
    en: {
      'validate.nameRequired': 'Enter a name.',
      'validate.nameFormat': 'Use only lowercase letters, digits and hyphens in the name, up to {max} characters (e.g. code-review).',
      'validate.descriptionRequired': 'Enter a description. The model reads it to decide whether to use the skill.',
      'validate.descriptionTooLong': 'Keep the description to {max} characters or fewer.',
      'validate.bodyRequired': 'Enter the instructions.',
      'validate.bodyTooLong': 'The instructions are too long. Keep them to {max} characters or fewer.',
      'parse.noFrontmatter': 'There is no name and description enclosed in "---" at the top. Write it in the SKILL.md format.',
      'validate.nameIsFolder': 'The name in {md} ("{name}") must be its folder\'s name, "{folder}". Only the user renames a skill, in Settings → Skills.',

      'files.escapes': '"{path}" points outside the skill\'s folder. Use a path inside it.',
      'files.noPath': 'The file has no path.',
      'files.tooDeep': '"{path}" is too deep or too long. Use at most {folders} folders and {max} characters.',
      'files.tooMany': 'Too many files. A skill can have up to {max}.',
      'files.tooBig': '"{path}" is too large. Each file can be up to {max}.',
      'files.totalTooBig': 'The files are too large together. A skill\'s files can add up to {max}.',
      'files.reserved': 'SKILL.md is the skill\'s instructions, so it can\'t be a file at the top of its folder.',
      'files.twice': 'There are two files at "{path}". Rename one of them.',
      'files.fileIsFolder': '"{path}" is a file, so it can\'t be used as a folder.',
      'package.error': '{name}: {error}',
      'package.badZip': 'It couldn\'t be read as a zip file. Check that it isn\'t damaged.',
      'package.noSkillMd': 'There is no SKILL.md. A skill\'s folder needs one.',
      'package.skillMdTooBig': 'SKILL.md is too large (limit {max}).',

      'creator.description': 'Use when creating a new skill or fixing an existing one. When asked things like "turn these steps into a skill", "make a skill" or "fix the ... skill".',

      'pageApi.description': 'Use when making a page that uses the model (a character to talk with, a writing tool) or reads and writes its own files. Through window.nbl a page uses the model and its site\'s files.',

      '3d.description': 'Use when making or changing 3D model and scene files (.glb, .gltf): a single model, a product still, a room, a model that matches a picture. The conventions that let the user change the same files in the scene editor, and how to build, check and render them.',
    },
    zh: {
      'validate.nameRequired': '请输入名称。',
      'validate.nameFormat': '名称只能使用小写字母、数字和连字符，且不超过 {max} 个字符（例如：code-review）。',
      'validate.descriptionRequired': '请输入说明。模型会根据说明决定是否使用该技能。',
      'validate.descriptionTooLong': '说明不能超过 {max} 个字符。',
      'validate.bodyRequired': '请输入指令正文。',
      'validate.bodyTooLong': '正文过长。请控制在 {max} 个字符以内。',
      'parse.noFrontmatter': '开头没有用“---”包围的 name 和 description。请按 SKILL.md 的格式书写。',
      'validate.nameIsFolder': '{md} 中的 name（{name}）必须与文件夹名“{folder}”相同。只有用户可以重命名技能（设置 → 技能）。',

      'files.escapes': '“{path}”指向技能文件夹之外。请使用文件夹内的路径。',
      'files.noPath': '文件没有路径。',
      'files.tooDeep': '“{path}”层级太深或太长。文件夹最多 {folders} 层，路径最多 {max} 个字符。',
      'files.tooMany': '文件太多。一个技能最多 {max} 个文件。',
      'files.tooBig': '“{path}”太大。每个文件最大 {max}。',
      'files.totalTooBig': '文件总大小太大。一个技能的文件合计最大 {max}。',
      'files.reserved': 'SKILL.md 是技能的指令，不能作为文件放在文件夹顶层。',
      'files.twice': '有两个“{path}”。请重命名其中一个。',
      'files.fileIsFolder': '“{path}”是文件，不能用作文件夹。',
      'package.error': '{name}：{error}',
      'package.badZip': '无法作为 zip 文件读取。请确认文件没有损坏。',
      'package.noSkillMd': '没有 SKILL.md。技能文件夹中需要有 SKILL.md。',
      'package.skillMdTooBig': 'SKILL.md 太大（上限 {max}）。',

      'creator.description': '在创建新技能或修改现有技能时使用。例如用户说“把这个流程做成技能”“创建一个技能”“修改某某技能”时。',

      'pageApi.description': '在制作使用模型的页面（可以对话的角色、写作工具等）或读写自身文件的页面时使用。页面通过 window.nbl 使用模型和站点的文件。',

      '3d.description': '在制作或修改 3D 模型和场景文件（.glb、.gltf）时使用：单个模型、产品照片、房间、与图片一致的模型等。让用户能在场景编辑器中修改同样文件的约定，以及如何构建、检查和渲染它们。',
    }
  }
);

