/* Aurora's own lint rules. Each stands for a mistake that was made here more than once; the message says what to do. */

const isCall = (node, names) =>
  node.callee.type === "Identifier" ? names.includes(node.callee.name) : node.callee.type === "MemberExpression" && names.includes(node.callee.property.name)

/** A window that asks the server without its key is refused, but only in the built app: the dev server takes anything. */
const oneDoor = {
  create: (context) => ({
    "CallExpression[callee.name='fetch']"(node) {
      context.report({
        node,
        message: "Ask Aurora's server through `api` or, for a stream or a file, `askServer` (lib/api.ts): they add its key and address. For any other address, disable this line and say why.",
      })
    },
  }),
}

/** Storage can be full or refused, and then throws: a setting that was stored first never took effect. */
const oneStorage = {
  create: (context) => ({
    "MemberExpression[object.name='localStorage'], MemberExpression[property.name='localStorage']"(node) {
      context.report({ node, message: "Use `store`, `stored` and `forget` (lib/storage.ts). Storage throws when it is full or refused, and what the listener asked for would not happen." })
    },
  }),
}

/** What is there already is counted in eslint-suppressions.json and may only become less. */
const noNewEffect = {
  create: (context) => ({
    CallExpression(node) {
      if (!isCall(node, ["useEffect", "useLayoutEffect"])) return
      context.report({
        node,
        message:
          "An effect is for what lies outside React. Worked out from props or state: do it while drawing. After a click or an answer: do it there. State that starts again with another song or page: give the component a `key`. A store or a browser value: `useSyncExternalStore`. If it does tie React to something outside, disable this line and name that thing.",
      })
    },
  }),
}

/** A disabled rule without a reason is copied to the next place. */
const reason = {
  create: (context) => ({
    Program() {
      for (const comment of context.sourceCode.getAllComments()) {
        if (/^\s*eslint-disable/.test(comment.value) && !/\s--\s+\S/.test(comment.value)) {
          context.report({ loc: comment.loc, message: "Say why the rule does not hold here: `// eslint-disable-next-line <rule> -- <reason>`. If there is no reason, mend the code instead." })
        }
        if (/^\s*eslint-disable(-next-line|-line)?\s*(--|$)/.test(comment.value)) {
          context.report({ loc: comment.loc, message: "Name the one rule that is disabled." })
        }
      }
    },
  }),
}

export default { rules: { "one-door": oneDoor, "one-storage": oneStorage, "no-new-effect": noNewEffect, reason } }
