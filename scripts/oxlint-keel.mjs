// Oxlint's parser rejects duplicate parameters and legacy octals in strict
// code. Sloppy CommonJS still permits both, so check those forms explicitly.
export default {
  meta: { name: "keel" },
  rules: {
    "no-dupe-args": {
      create(context) {
        function check(node) {
          const names = new Set();
          // Only simple parameter lists allow duplicates at parse time.
          for (const parameter of node.params) {
            if (parameter.type !== "Identifier") continue;
            if (names.has(parameter.name))
              context.report({
                node: parameter,
                message: "Duplicate parameter name.",
              });
            names.add(parameter.name);
          }
        }
        return { FunctionDeclaration: check, FunctionExpression: check };
      },
    },
    "no-octal": {
      create(context) {
        return {
          Literal(node) {
            if (typeof node.value === "number" && /^0[0-9]/u.test(node.raw))
              context.report({
                node,
                message:
                  "Use an explicit numeric base instead of a leading zero.",
              });
          },
        };
      },
    },
    // Keel does not configure React Compiler. Require a review of the
    // configuration and its gating semantics before enabling compilation.
    "no-react-compiler": {
      create(context) {
        const report = (node) =>
          context.report({
            node,
            message:
              "Review React Compiler configuration and gating before enabling it.",
          });
        return {
          Literal(node) {
            if (
              typeof node.value === "string" &&
              /^(?:babel-plugin-react-compiler|react-compiler-runtime|oxc-transform-react)(?:\/|$)/u.test(
                node.value,
              )
            )
              report(node);
          },
          ImportDeclaration(node) {
            if (node.source.value !== "@vitejs/plugin-react") return;
            // Only allow direct calls with statically reviewable options.
            // Vite enables compilation for both true and an options object.
            for (const specifier of node.specifiers) {
              if (specifier.type !== "ImportDefaultSpecifier") {
                report(specifier);
                continue;
              }
              const [binding] =
                context.sourceCode.getDeclaredVariables(specifier);
              for (const { identifier } of binding.references) {
                const call = identifier.parent;
                if (
                  call.type !== "CallExpression" ||
                  call.callee !== identifier
                ) {
                  report(identifier);
                  continue;
                }
                if (!call.arguments.length) continue;
                const [options] = call.arguments;
                if (
                  options.type !== "ObjectExpression" ||
                  options.properties.some(
                    (property) =>
                      property.type !== "Property" ||
                      property.computed ||
                      ((property.key.name ?? property.key.value) ===
                        "compiler" &&
                        property.value.value !== false),
                  )
                )
                  report(options);
              }
            }
          },
          ExpressionStatement(node) {
            if (
              typeof node.directive === "string" &&
              /^use memo if\b/u.test(node.directive)
            )
              report(node);
          },
        };
      },
    },
  },
};
