// What the shell itself says (dialogs, its error page), in the system's first preferred language: Japanese,
// Simplified Chinese, else English (docs/writing.md)

pub struct Text {
  pub lang: &'static str,
  pub webkit_title: &'static str,
  /// {found}: the WebKit version of this Mac
  pub webkit: &'static str,
  pub sandbox_title: &'static str,
  pub sandbox: &'static str,
  pub not_found_title: &'static str,
  /// {path}: the address asked for
  pub not_found: &'static str,
  pub unreadable_title: &'static str,
  pub unreadable: &'static str,
}

const JA: Text = Text {
  lang: "ja",
  webkit_title: "macOS か Safari の更新が必要です",
  webkit: "このアプリには Safari 26 以降の WebKit が必要です（この Mac は WebKit {found}）。macOS か Safari を更新してから、もう一度開いてください。",
  sandbox_title: "プレビューとコードの実行を止めました",
  sandbox: "この macOS では、アプリが動かすページとコードを外部と通信できない状態にする設定が使えません。そのため、ページのプレビューとコードの実行は失敗します。アプリの更新を確認してください。",
  not_found_title: "見つかりません",
  not_found: "{path} はアプリの中にありません。アプリを開いたときに出る場合は、アプリを入れ直してください。",
  unreadable_title: "読み込めませんでした",
  unreadable: "{path} を読み込めませんでした。アプリを入れ直してください。",
};

const EN: Text = Text {
  lang: "en",
  webkit_title: "Update macOS or Safari",
  webkit: "This app needs the WebKit of Safari 26 or later (this Mac has WebKit {found}). Update macOS or Safari, then open the app again.",
  sandbox_title: "Previews and running code are off",
  sandbox: "On this version of macOS the app cannot keep the pages and code it runs from reaching the network, so page previews and running code fail. Check for an app update.",
  not_found_title: "Not found",
  not_found: "{path} is not part of the app. If this shows when the app opens, reinstall the app.",
  unreadable_title: "Could not load",
  unreadable: "{path} could not be loaded. Reinstall the app.",
};

const ZH: Text = Text {
  lang: "zh-CN",
  webkit_title: "需要更新 macOS 或 Safari",
  webkit: "此应用需要 Safari 26 或更高版本的 WebKit（此 Mac 为 WebKit {found}）。请更新 macOS 或 Safari，然后重新打开此应用。",
  sandbox_title: "已关闭预览和代码运行",
  sandbox: "在此版本的 macOS 上，应用无法阻止其运行的页面和代码连接网络，因此页面预览和代码运行会失败。请检查应用更新。",
  not_found_title: "未找到",
  not_found: "{path} 不在应用中。如果打开应用时出现此页面，请重新安装应用。",
  unreadable_title: "无法加载",
  unreadable: "无法加载 {path}。请重新安装应用。",
};

pub fn get() -> &'static Text {
  static LANG: std::sync::OnceLock<&'static Text> = std::sync::OnceLock::new();
  LANG.get_or_init(|| {
    let first = crate::macos::preferred_language().unwrap_or_default();
    if first.starts_with("ja") {
      &JA
    } else if first.starts_with("zh") {
      &ZH
    } else {
      &EN
    }
  })
}
