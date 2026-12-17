/**
 * fileIcons — 文件树图标（对齐 VS Code 扩展 Material Icon Theme）
 *
 * 图标资源来自 VS Code 扩展「Material Icon Theme」（pkief.material-icon-theme，MIT），
 * 原样存放于 src/assets/file-icons/（许可证见同目录 LICENSE.txt）。
 * 映射关系同样取自该扩展的 dist/material-icons.json：
 * 文件名（精确匹配，优先级最高）→ 扩展名 → 通用文件图标。
 */
const ICON_URLS = import.meta.glob('../assets/file-icons/*.svg', {
    eager: true,
    query: '?url',
    import: 'default'
});

function iconUrl(iconId) {
    return ICON_URLS[`../assets/file-icons/${iconId}.svg`]
        || ICON_URLS['../assets/file-icons/file.svg'];
}

// 精确文件名匹配（小写）
const FILE_NAMES = {
    'package.json': 'nodejs',
    'package-lock.json': 'nodejs',
    'yarn.lock': 'yarn',
    'pnpm-lock.yaml': 'pnpm',
    'tsconfig.json': 'tsconfig',
    'jsconfig.json': 'jsconfig',
    'vite.config.js': 'vite',
    'vite.config.ts': 'vite',
    'webpack.config.js': 'webpack',
    'rollup.config.js': 'rollup',
    'babel.config.js': 'babel',
    '.babelrc': 'babel',
    '.eslintrc': 'eslint',
    '.eslintrc.js': 'eslint',
    '.eslintrc.json': 'eslint',
    '.prettierrc': 'prettier',
    '.prettierrc.json': 'prettier',
    '.gitignore': 'git',
    '.gitattributes': 'git',
    '.gitmodules': 'git',
    '.editorconfig': 'editorconfig',
    '.npmrc': 'npm',
    '.nvmrc': 'nodejs',
    '.env': 'tune',
    '.env.local': 'tune',
    'dockerfile': 'docker',
    'docker-compose.yml': 'docker',
    'makefile': 'makefile',
    'license': 'license',
    'license.md': 'license',
    'readme': 'readme',
    'readme.md': 'readme',
    'changelog': 'changelog',
    'changelog.md': 'changelog',
    'contributors.md': 'authors'
};

// 扩展名匹配（小写，不含点）
const FILE_EXTENSIONS = {
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'react',
    ts: 'typescript',
    tsx: 'react_ts',
    mts: 'typescript',
    cts: 'typescript',
    vue: 'vue',
    svelte: 'svelte',
    astro: 'astro',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'sass',
    sass: 'sass',
    less: 'less',
    styl: 'stylus',
    json: 'json',
    jsonc: 'json',
    json5: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    toml: 'toml',
    xml: 'xml',
    md: 'markdown',
    mdx: 'mdx',
    rst: 'markdown',
    txt: 'document',
    log: 'log',
    csv: 'table',
    tsv: 'table',
    sh: 'console',
    bash: 'console',
    zsh: 'console',
    fish: 'console',
    ps1: 'powershell',
    bat: 'console',
    cmd: 'console',
    py: 'python',
    pyi: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    kts: 'kotlin',
    c: 'c',
    h: 'h',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    hpp: 'hpp',
    hxx: 'hpp',
    cs: 'csharp',
    php: 'php',
    rb: 'ruby',
    lua: 'lua',
    pl: 'perl',
    pm: 'perl',
    r: 'r',
    swift: 'swift',
    dart: 'dart',
    scala: 'scala',
    clj: 'clojure',
    cljs: 'clojure',
    ex: 'elixir',
    exs: 'elixir',
    erl: 'erlang',
    hs: 'haskell',
    ml: 'ocaml',
    mli: 'ocaml',
    fs: 'fsharp',
    fsx: 'fsharp',
    vb: 'visualstudio',
    asm: 'assembly',
    sql: 'database',
    graphql: 'graphql',
    gql: 'graphql',
    proto: 'proto',
    ini: 'settings',
    conf: 'settings',
    cfg: 'settings',
    properties: 'settings',
    env: 'tune',
    diff: 'diff',
    patch: 'git',
    lock: 'lock',
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    webp: 'image',
    bmp: 'image',
    tif: 'image',
    tiff: 'image',
    svg: 'svg',
    ico: 'image',
    pdf: 'pdf',
    zip: 'zip',
    tar: 'zip',
    gz: 'zip',
    tgz: 'zip',
    '7z': 'zip',
    rar: 'zip',
    bz2: 'zip',
    xz: 'zip',
    mp3: 'audio',
    wav: 'audio',
    flac: 'audio',
    m4a: 'audio',
    ogg: 'video',
    mp4: 'video',
    webm: 'video',
    avi: 'video',
    mov: 'video',
    mkv: 'video',
    wmv: 'video',
    ttf: 'font',
    otf: 'font',
    woff: 'font',
    woff2: 'font',
    eot: 'font',
    ipynb: 'jupyter',
    tex: 'tex',
    bib: 'bibliography',
    wasm: 'webassembly',
    exe: 'exe',
    dll: 'dll',
    so: 'dll',
    apk: 'android',
    jar: 'jar',
    class: 'javaclass'
};

// 文件夹名 → [关闭图标, 展开图标]
const FOLDER_NAMES = {
    src: ['folder-src', 'folder-src-open'],
    test: ['folder-test', 'folder-test-open'],
    tests: ['folder-test', 'folder-test-open'],
    components: ['folder-components', 'folder-components-open'],
    views: ['folder-views', 'folder-views-open'],
    assets: ['folder-resource', 'folder-resource-open'],
    public: ['folder-public', 'folder-public-open'],
    docs: ['folder-docs', 'folder-docs-open'],
    node_modules: ['folder-node', 'folder-node-open'],
    '.git': ['folder-git', 'folder-git-open'],
    dist: ['folder-dist', 'folder-dist-open'],
    build: ['folder-dist', 'folder-dist-open'],
    config: ['folder-config', 'folder-config-open'],
    configs: ['folder-config', 'folder-config-open'],
    styles: ['folder-css', 'folder-css-open'],
    style: ['folder-css', 'folder-css-open'],
    utils: ['folder-utils', 'folder-utils-open'],
    lib: ['folder-lib', 'folder-lib-open'],
    scripts: ['folder-scripts', 'folder-scripts-open'],
    images: ['folder-images', 'folder-images-open'],
    img: ['folder-images', 'folder-images-open'],
    icons: ['folder-images', 'folder-images-open'],
    js: ['folder-javascript', 'folder-javascript-open'],
    ts: ['folder-typescript', 'folder-typescript-open'],
    css: ['folder-css', 'folder-css-open'],
    api: ['folder-api', 'folder-api-open'],
    app: ['folder-app', 'folder-app-open'],
    apps: ['folder-app', 'folder-app-open'],
    core: ['folder-core', 'folder-core-open'],
    server: ['folder-server', 'folder-server-open'],
    client: ['folder-client', 'folder-client-open'],
    db: ['folder-database', 'folder-database-open'],
    data: ['folder-database', 'folder-database-open'],
    database: ['folder-database', 'folder-database-open'],
    models: ['folder-class', 'folder-class-open'],
    model: ['folder-class', 'folder-class-open'],
    routes: ['folder-routes', 'folder-routes-open'],
    router: ['folder-routes', 'folder-routes-open'],
    store: ['folder-store', 'folder-store-open'],
    stores: ['folder-store', 'folder-store-open'],
    hooks: ['folder-hook', 'folder-hook-open'],
    layouts: ['folder-layout', 'folder-layout-open'],
    pages: ['folder-views', 'folder-views-open'],
    plugins: ['folder-plugin', 'folder-plugin-open'],
    static: ['folder-resource', 'folder-resource-open'],
    templates: ['folder-template', 'folder-template-open'],
    types: ['folder-typescript', 'folder-typescript-open'],
    vendor: ['folder-lib', 'folder-lib-open'],
    bin: ['folder-dist', 'folder-dist-open'],
    cache: ['folder-temp', 'folder-temp-open'],
    coverage: ['folder-coverage', 'folder-coverage-open'],
    logs: ['folder-log', 'folder-log-open'],
    temp: ['folder-temp', 'folder-temp-open'],
    tmp: ['folder-temp', 'folder-temp-open'],
    package: ['folder-packages', 'folder-packages-open'],
    packages: ['folder-packages', 'folder-packages-open'],
    tools: ['folder-tools', 'folder-tools-open'],
    example: ['folder-examples', 'folder-examples-open'],
    examples: ['folder-examples', 'folder-examples-open']
};

/**
 * 解析文件图标
 * @param {string} name 文件名（含扩展名）
 * @returns {{ url: string }} 图标资源地址
 */
export function resolveFileIcon(name) {
    const lower = String(name || '').toLowerCase();
    const byName = FILE_NAMES[lower];
    if (byName) return { url: iconUrl(byName) };
    const dot = lower.lastIndexOf('.');
    const ext = dot > 0 ? lower.slice(dot + 1) : '';
    return { url: iconUrl(FILE_EXTENSIONS[ext] || 'file') };
}

/**
 * 解析文件夹图标
 * @param {string} name 文件夹名
 * @param {boolean} expanded 是否处于展开状态
 * @returns {{ url: string }} 图标资源地址
 */
export function resolveFolderIcon(name, expanded = false) {
    const pair = FOLDER_NAMES[String(name || '').toLowerCase()];
    if (!pair) return { url: iconUrl(expanded ? 'folder-open' : 'folder') };
    return { url: iconUrl(expanded ? pair[1] : pair[0]) };
}
