const globals = require("globals");

module.exports = [
    // 单独的 ignores 对象才是全局忽略：dist 是 esbuild 打包产物，node_modules 是第三方代码
    { ignores: ["dist/**", "node_modules/**"] },

    {
        files: ["**/*.js"],
        languageOptions: {
            globals: {
                ...globals.commonjs,
                ...globals.node,
                ...globals.mocha,
            },

            ecmaVersion: 2022,
            sourceType: "commonjs",
        },

        rules: {
            "no-const-assign": "warn",
            "no-this-before-super": "warn",
            "no-undef": "warn",
            "no-unreachable": "warn",
            "no-unused-vars": "warn",
            "constructor-super": "warn",
            "valid-typeof": "warn",
        },
    },
];
