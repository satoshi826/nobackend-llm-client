// Texts of choosing among the image models (bookmarks, marks, a call's model), apart from messages.ts since only the
// chunk loaded on use shows them (Japanese is the reference; see docs/writing.md)
import { defineMessages, formatList } from '../../../lib/i18n';
import { providerName } from '../state';
import type { ImageModelInfo } from './providers/common';

export const t = defineMessages(
  {
    'model.marks': '{provider} の表示: {marks}',
    'mark.highest quality': '最高品質',
    'mark.recommended': 'おすすめ',
    'mark.featured': '注目',
    'mark.fastest': '最速',
    'tool.noteOther': '設定のモデルでもブックマークしたモデルでもないので、確認しています。',
    'settings.bookmarks': 'ブックマーク',
    'settings.bookmarksHelp': '会話のモデルが画像モデルを選ぶときに、最初に見る一覧です。「常に許可」のとき、確認なしで使うのは画像を作るモデルとここのモデルだけです。メモは選ぶ手がかりとして会話のモデルに渡ります。',
    'settings.bookmarkAdd': 'モデルを追加…',
    'settings.bookmarkNote': '{name} のメモ',
    'settings.bookmarkHint': 'メモ（例: 高品質・写真向き）',
    'err.noSuchModel': '「{name}」という画像モデルは、使える接続先にありません。画像は作っていません。list_models（kind は image、query は名前の一部）で探し、一覧の書き方で指定してください。なければ、ユーザーにそう伝えて、どのモデルにするか尋ねてください。',
    'err.severalModels': '「{name}」は複数の接続先にあります。画像は作っていません。次のどれかを model に指定してください: {models}'
  },
  {
    en: {
      'model.marks': '{provider} says: {marks}',
      'mark.highest quality': 'highest quality',
      'mark.recommended': 'recommended',
      'mark.featured': 'featured',
      'mark.fastest': 'fastest',
      'tool.noteOther': 'Asked because it is neither the model set in Settings nor a bookmarked one.',
      'settings.bookmarks': 'Bookmarks',
      'settings.bookmarksHelp': 'What chat models see first when they choose an image model. With "Always allow", only the image model above and these run without asking. A note goes to the chat model, to choose by.',
      'settings.bookmarkAdd': 'Add a model…',
      'settings.bookmarkNote': 'Note on {name}',
      'settings.bookmarkHint': 'Note, e.g. high quality, for photos',
      'err.noSuchModel': 'No image model the user can use is called "{name}". No image was made. Look for it with list_models (kind image, part of the name as query) and give the name as listed. If it is not there, tell the user so and ask which model to use.',
      'err.severalModels': '"{name}" is offered by several providers. No image was made. Call again with one of these as model: {models}'
    },
    zh: {
      'model.marks': '{provider} 标注：{marks}',
      'mark.highest quality': '最高质量',
      'mark.recommended': '推荐',
      'mark.featured': '精选',
      'mark.fastest': '最快',
      'tool.noteOther': '它既不是设置中的模型，也不是收藏的模型，因此需要确认。',
      'settings.bookmarks': '收藏',
      'settings.bookmarksHelp': '对话模型选择图像模型时首先看到的列表。设为“始终允许”时，只有上面的图像模型和这里的模型无需确认即可使用。备注会提供给对话模型作为选择依据。',
      'settings.bookmarkAdd': '添加模型…',
      'settings.bookmarkNote': '{name} 的备注',
      'settings.bookmarkHint': '备注（例如：高质量、适合照片）',
      'err.noSuchModel': '可用的服务商中没有名为“{name}”的图像模型。未生成图像。请用 list_models（kind 为 image，query 为名称的一部分）查找，并按列表中的写法指定。如果没有，请告诉用户并询问要用哪个模型。',
      'err.severalModels': '多个服务商都提供“{name}”。未生成图像。请在 model 中指定其中之一：{models}'
    }
  }
);

/** What a model's provider marks it as, naming the provider ('' when it marks nothing) */
export const marksText = (m: Pick<ImageModelInfo, 'providerId' | 'marks'>) => (m.marks?.length ? t('model.marks', { provider: providerName(m.providerId), marks: formatList(m.marks.map((x) => t(`mark.${x}`))) }) : '');
