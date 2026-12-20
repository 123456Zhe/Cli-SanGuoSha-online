import tseslint from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";

const rules = {
  ...tseslint.configs["recommended-type-checked"].rules,
  "@typescript-eslint/no-floating-promises": "error",
};

export default [
  // 逐项豁免（修好后移出）：界伊籍/机捷 由 issue #26 在另一分支重写，同步排除在
  // tsconfig.generals.json 之外，这里也先不 lint（否则没有类型信息会解析失败）。
  { ignores: ["generals/界伊籍/机捷.skill.ts"] },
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
