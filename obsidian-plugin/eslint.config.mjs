import js from "@eslint/js";
import typescript from "@typescript-eslint/eslint-plugin";
import globals from "globals";

export default [
  { ignores: ["main.js"] },
  js.configs.recommended,
  ...typescript.configs["flat/recommended"],
  {
    languageOptions: { globals: globals.node },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": ["error", { args: "none" }],
      "@typescript-eslint/ban-ts-comment": "off",
      "no-prototype-builtins": "off",
      "@typescript-eslint/no-empty-function": "off",
    },
  },
];
