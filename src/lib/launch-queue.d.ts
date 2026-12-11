// What of the Launch Handler API the app calls, which lib.dom does not declare: missing where the browser has none
interface Window {
  readonly launchQueue?: { setConsumer(consumer: (launch: { readonly targetURL?: string }) => void): void };
}
