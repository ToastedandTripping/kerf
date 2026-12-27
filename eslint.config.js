import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

// Invoke rules (STOP reachability): every Tauri command named in `src` is a
// literal, so the scan of those literals (stopIdentityScan.test.ts) sees them
// all. A later block that sets `no-restricted-syntax` for these files replaces
// this list, so it must spread it.
const invokeRestrictions = [
  {
    selector: "CallExpression[callee.name=/^invoke(Machine)?$/][arguments.0.type!='Literal']",
    message: "invoke: the command name must be a string literal.",
  },
  {
    selector: [
      "ImportSpecifier[imported.name='invoke'][local.name!='invoke']",
      "ImportSpecifier[imported.name='invokeMachine'][local.name!='invokeMachine']",
    ].join(", "),
    message: "invoke: do not rename it on import.",
  },
  {
    selector: [
      "ImportDeclaration[source.value='@tauri-apps/api/core'] > ImportNamespaceSpecifier",
      "ExportAllDeclaration[source.value='@tauri-apps/api/core']",
      "ExportNamedDeclaration[source.value='@tauri-apps/api/core']",
    ].join(", "),
    message: "invoke: import it by name, never through a namespace or a re-export.",
  },
  {
    // The package root re-exports the core as `core`.
    selector: [
      "ImportDeclaration[source.value='@tauri-apps/api']",
      "ExportAllDeclaration[source.value='@tauri-apps/api']",
      "ExportNamedDeclaration[source.value='@tauri-apps/api']",
      "ImportExpression[source.value='@tauri-apps/api']",
    ].join(", "),
    message: "invoke: import from the core module, never from the package root.",
  },
  {
    // A use that is not a call of it: an alias, an argument, a shorthand property.
    selector:
      "Identifier[name=/^invoke(Machine)?$/]" +
      ":not(CallExpression > Identifier.callee)" +
      ":not(ImportSpecifier > Identifier)" +
      ":not(MemberExpression[computed=false] > Identifier.property)" +
      ":not(Property[shorthand=false] > Identifier.key)" +
      ":not(TSTypeQuery > Identifier)",
    message: "invoke: call it directly, never pass it around as a value.",
  },
  {
    selector: [
      "ImportExpression[source.value='@tauri-apps/api/core']",
      "ImportExpression[source.quasis.0.value.cooked='@tauri-apps/api/core']",
    ].join(", "),
    message: "invoke: no dynamic import of the Tauri core.",
  },
  {
    selector: [
      "MemberExpression[property.name='__TAURI_INTERNALS__']",
      "MemberExpression[property.value='__TAURI_INTERNALS__']",
      "ObjectPattern > Property[key.name='__TAURI_INTERNALS__']",
    ].join(", "),
    message: "invoke: never reach the bridge's internals.",
  },
];

export default tseslint.config(
  // Ignore generated/compiled output
  {
    ignores: [
      "dist/**",
      "src-tauri/target/**",
      "node_modules/**",
      "*.config.js",
      "*.config.ts",
      "vite.config.ts",
      "tailwind.config.ts",
    ],
  },

  // Base JS recommended
  js.configs.recommended,

  // TypeScript recommended (NOT type-checked — no parserOptions.project needed)
  ...tseslint.configs.recommended,

  // React hooks rules
  {
    plugins: { "react-hooks": reactHooks },
    rules: {
      // rules-of-hooks catches real bugs; exhaustive-deps fixes are behavior-changing
      // in this codebase (84 hook sites) — kept as warn, not error, per Phase 2 plan
      ...reactHooks.configs.recommended.rules,
      "react-hooks/exhaustive-deps": "warn",

      // react-hooks v7 new rules: set-state-in-effect and refs access during render.
      // These flag real patterns throughout the codebase (dialogs, loading states, previews).
      // Fixing them is behavior-changing and out of scope for Phase 2 (cleanup only).
      // Surface as warnings so they are visible without blocking lint gate.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",

      // ~10 third-party boundary sites (pdf.js oplist, Tauri path narrowing);
      // downgraded to warn so lint gates on errors only
      "@typescript-eslint/no-explicit-any": "warn",

      // tsc strict + noUnusedLocals/Params already enforces these; keep as off to avoid
      // false positives on intentionally-unused function overloads
      "@typescript-eslint/no-unused-vars": "off",

      // js.recommended rules that surface pre-existing patterns not safe to fix without
      // behavior analysis — downgraded to warn for Phase 2.
      // no-useless-assignment: reassignment patterns in geometry/SVG parsers need
      //   per-site analysis before changing (e.g. reset-in-loop vs genuinely dead write).
      "no-useless-assignment": "warn",
      // no-empty: intentional empty catch blocks (try/catch for optional Tauri API, etc.)
      "no-empty": "warn",
      // prefer-const: pre-existing let declarations throughout; safe to fix but not
      //   behavior-preserving in the strictest sense — defer to Phase 3.
      "prefer-const": "warn",
    },
  },

  // Invoke rules. activityLedger.ts is the one file that calls invoke with a
  // command name it was given.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/__tests__/**", "src/**/*.test.{ts,tsx}", "src/lib/machine/activityLedger.ts"],
    rules: { "no-restricted-syntax": ["error", ...invokeRestrictions] },
  }
);
