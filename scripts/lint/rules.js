// The repo's own lint rules (oxlint JS plugin, .oxlintrc.json)

/**
 * postMessage is called as a statement, never in a tail position (returned, or an arrow's body): JavaScriptCore
 * (Safari, WebKit) drops the caller's frame on a tail call in strict code, and a window's message then comes from the
 * receiver itself, which the pages that check e.source ignore
 */
const postMessageStatement = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'postMessage') return;
        const parent = node.parent.type === 'ChainExpression' ? node.parent.parent : node.parent;
        if (parent.type !== 'ExpressionStatement') context.report({ node, message: 'Call postMessage as a statement: in a tail position WebKit takes the receiver for its sender' });
      }
    };
  }
};

export default { meta: { name: 'repo' }, rules: { 'post-message-statement': postMessageStatement } };
