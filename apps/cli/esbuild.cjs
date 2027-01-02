// Only the optional pi-tui native loaders need a file URL in the standalone CommonJS bundle.
// Fail on any new import.meta dependency so package-relative assets cannot silently move.
module.exports = {
  logOverride: { 'empty-import-meta': 'error' },
  plugins: [
    {
      name: 'pi-tui-native-url',
      setup(build) {
        build.onLoad({ filter: /[\\/]pi-tui[\\/]dist[\\/]native-(module-path|platform)\.js$/ }, async ({ path }) => ({
          contents: (await require('node:fs/promises').readFile(path, 'utf8')).replaceAll(
            'import.meta.url',
            'require("node:url").pathToFileURL(__filename).href',
          ),
        }));
      },
    },
  ],
};
