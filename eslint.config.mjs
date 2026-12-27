import tseslint from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";

const rules = {
  ...tseslint.configs["recommended-type-checked"].rules,
  "@typescript-eslint/no-floating-promises": "error",
};

export default [
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser,
      parserOptions: {
        project: "./tsconfig.json",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules,
  },
  // 武将包（issue #29）：与 src/ 同一套规则，类型信息来自 tsconfig.generals.json。
  // examples/generals/ 是 generals/ 的逐字节镜像（examples:check 保证），不重复 lint。
  {
    files: ["generals/**/*.ts"],
    languageOptions: {
      parser,
      parserOptions: {
        project: "./tsconfig.generals.json",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules,
  },
];
