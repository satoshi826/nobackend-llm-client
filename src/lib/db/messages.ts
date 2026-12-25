// Texts of lib/db (errors)
import { defineMessages } from '../i18n';

export const t = defineMessages(
  {
    'export.notBackup': 'このアプリのバックアップファイルではありません。このアプリで書き出したファイルを選んでください。',
    'export.tooNew': '新しいバージョンのアプリで書き出されたファイルのため読み込めません。アプリを読み込み直して最新にしてから試してください。',
    'export.badFormat': 'ファイルの形式が正しくないため読み込めません。ファイルが壊れていないか確認してください。',
    'export.tooLarge': 'ファイルを展開すると大きすぎるため読み込めません。このアプリで書き出したままのファイルを選んでください。',
    'files.changedOutside': '{path} はアプリの外で変更されています。読み直してから変更してください。',
    'files.readOnly': '{path} は読み取り専用のため、変更できません。',
    'files.badName': '{path} はフォルダに保存できない名前です。「.」で始まるフォルダとシステムが使う名前は使えません。名前を変えてください。',
    'files.folderNotAllowed': 'フォルダ「{folder}」を使う許可がありません。「ファイル」タブで許可してください。',
    'files.folderTaken': 'フォルダに同じ名前のファイルがすでにあるため、移せませんでした（{paths}）。空のフォルダを選んでください。',
    'files.backupTaken': 'フォルダに同じ名前のファイルがすでにあるため、バックアップしませんでした（{paths}）。空のフォルダを選んでください。',
    'files.andMore': '{paths} など {count} 件',
    'files.tooLarge': '{path} は 30 MB を超えるため、アプリでは開けません。',
    'files.tooLargeForTrash': '30 MB を超えるファイルは「最近削除した項目」に入れられないため、削除しませんでした（{paths}）。フォルダを開いて、そこで削除してください。',
    'files.tooLargeToSave': '{path} は {size} MB あり、1 つのファイルの上限（{max} MB）を超えるため、保存できませんでした。小さくするか、複数のファイルに分けてください。',
    'images.noData': '画像のデータが見つかりませんでした。',
  },
  {
    en: {
      'export.notBackup': 'This is not a backup file from this app. Choose a file exported from this app.',
      'export.tooNew': 'This file was exported by a newer version of the app and cannot be imported. Reload the app to update it, then try again.',
      'export.badFormat': 'The file format is invalid, so it cannot be imported. Check that the file is not damaged.',
      'export.tooLarge': 'The file is too large once unpacked, so it cannot be imported. Choose the file as this app exported it.',
      'files.changedOutside': '{path} changed outside the app. Read it again, then change it.',
      'files.readOnly': "{path} is read-only, so it can't be changed.",
      'files.badName': "{path} can't be saved in the folder: folders whose names start with \".\" and names the system uses aren't allowed. Choose another name.",
      'files.folderNotAllowed': 'The app isn\'t allowed to use the folder "{folder}". Allow it in the Files tab.',
      'files.folderTaken': "The folder already has files with the same names ({paths}), so the files weren't moved. Choose an empty folder.",
      'files.backupTaken': "The folder already has files with the same names ({paths}), so nothing was backed up. Choose an empty folder.",
      'files.andMore': '{paths}; {count} in all',
      'files.tooLarge': "{path} is larger than 30 MB, so the app can't open it.",
      'files.tooLargeForTrash': "Files larger than 30 MB can't be kept in Recently deleted, so these weren't deleted ({paths}). Open the folder and delete them there.",
      'files.tooLargeToSave': "{path} wasn't saved: it is {size} MB, and one file may hold {max} MB at most. Make it smaller, or split it into several files.",
      'images.noData': 'The image data was not found.',
    },
    zh: {
      'export.notBackup': '这不是本应用的备份文件。请选择从本应用导出的文件。',
      'export.tooNew': '此文件由更新版本的应用导出，无法导入。请重新加载应用以更新到最新版本后再试。',
      'export.badFormat': '文件格式不正确，无法导入。请检查文件是否已损坏。',
      'export.tooLarge': '此文件解压后过大，无法导入。请选择本应用导出的原始文件。',
      'files.changedOutside': '{path} 已在应用外被更改。请重新读取后再更改。',
      'files.readOnly': '{path} 是只读文件，无法更改。',
      'files.badName': '{path} 无法保存到文件夹：不能使用以“.”开头的文件夹名和系统使用的名称。请更换名称。',
      'files.folderNotAllowed': '应用没有使用文件夹“{folder}”的权限。请在“文件”标签页中允许。',
      'files.folderTaken': '文件夹中已有同名文件（{paths}），因此未能移动。请选择一个空文件夹。',
      'files.backupTaken': '文件夹中已有同名文件（{paths}），因此未备份。请选择一个空文件夹。',
      'files.andMore': '{paths} 等，共 {count} 个',
      'files.tooLarge': '{path} 超过 30 MB，应用无法打开。',
      'files.tooLargeForTrash': '超过 30 MB 的文件无法放入“最近删除”，因此未删除（{paths}）。请打开文件夹，在其中删除。',
      'files.tooLargeToSave': '{path} 有 {size} MB，超过单个文件的上限（{max} MB），因此未能保存。请将其缩小，或拆分为多个文件。',
      'images.noData': '找不到图像数据。',
    }
  }
);
