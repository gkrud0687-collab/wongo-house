// 설치 파일 만들기: node scripts/dist.cjs real|test [--publish]
// real = 진짜 판(원고 하우스), test = 테스트 판(따로 저장·따로 업데이트)
// GitHub 저장소 주인/이름은 config/release.json 에 적음.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const flavor = process.argv[2] === 'test' ? 'test' : 'real';
const publish = process.argv.includes('--publish');
const rel = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'release.json'), 'utf8'));
const fb = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', `firebase.${flavor}.json`), 'utf8'));
if (!fb.apiKey) { console.error(`config/firebase.${flavor}.json 에 Firebase 설정값이 없어요.`); if (!process.argv.includes('--allow-empty')) process.exit(1); }

fs.writeFileSync(path.join(ROOT, 'flavor.json'), JSON.stringify({ flavor }) + '\n');
execSync('node scripts/patch-nsis.cjs', { cwd: ROOT, stdio: 'inherit' });
execSync('node scripts/build.mjs', { cwd: ROOT, stdio: 'inherit' });

const base = require(path.join(ROOT, 'package.json')).build;
const isTest = flavor === 'test';
const config = {
  ...base,
  appId: isTest ? 'com.wongohouse.test' : 'com.wongohouse.app',
  productName: isTest ? 'WongoHouseTest' : 'WongoHouse',
  extraMetadata: { name: isTest ? 'wongo-house-test' : 'wongo-house' },
  directories: { output: isTest ? 'release/test' : 'release/real' },
  // 다른 판의 Firebase 설정은 넣지 않음
  files: [...base.files, `config/firebase.${flavor}.json`],
  nsis: { ...base.nsis, shortcutName: isTest ? '원고 하우스 테스트 판' : '원고 하우스', artifactName: (isTest ? 'WongoHouseTest' : 'WongoHouse') + '-Setup-${version}.${ext}' },
  // 테스트 판은 따로 저장소에서 업데이트 → 진짜 판과 섞이지 않음
  publish: [{ provider: 'github', owner: rel.owner, repo: isTest ? rel.testRepo : rel.repo, releaseType: 'release' }],
};
const builder = require('electron-builder');
builder.build({ targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64), config, publish: publish ? 'always' : 'never' })
  .then((out) => { console.log('만들었어요:\n' + out.join('\n')); fs.writeFileSync(path.join(ROOT, 'flavor.json'), JSON.stringify({ flavor: 'real' }) + '\n'); })
  .catch((e) => { console.error(e); process.exit(1); });
