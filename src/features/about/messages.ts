// Texts of the about_app and list_models tools
import { defineMessages } from '../../lib/i18n';

export const t = defineMessages(
  {
    label: 'アプリの情報',
    aboutApp: 'アプリの仕組み',
    listModels: 'モデルの一覧'
  },
  {
    en: {
      label: 'About this app',
      aboutApp: 'How this app works',
      listModels: 'Model list'
    },
    zh: {
      label: '本应用的信息',
      aboutApp: '本应用的工作方式',
      listModels: '模型列表'
    }
  }
);
