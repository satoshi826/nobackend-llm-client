/**
 * Chrome on Android, outside the installed app: its menu installs the app, though Chrome may not offer it itself
 * (other browsers on Android name their menus otherwise; an app's web view installs nothing)
 */
export const androidChromeTab =
  typeof navigator !== 'undefined' &&
  /Android/.test(navigator.userAgent) &&
  /Chrome\//.test(navigator.userAgent) &&
  !/SamsungBrowser|EdgA|OPR|Firefox|; wv\)/.test(navigator.userAgent) &&
  !(typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches);

/**
 * Touch-first device (phone, tablet). There, Enter in the input box inserts a newline (send via the button),
 * and text fields are focused automatically only where typing is the whole point (focusing one brings up the
 * on-screen keyboard).
 */
export const touchDevice = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
