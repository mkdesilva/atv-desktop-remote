/**
 * Give the packaged app's executables their own Mach-O UUIDs.
 *
 * macOS tracks Local Network permission by the executable's LC_UUID. Every app
 * built on the same Electron release ships the same UUID, so macOS confuses them
 * and never shows the permission prompt for the later one (Apple TN3179).
 *
 * UUIDs are derived from the app id, so the grant survives rebuilds.
 *
 * electron-builder afterPack hook, or: node build/rotate_uuid.js <App.app> <appId>
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LC_UUID = 0x1b;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;

function patchSlice(buf, start, seed) {
    if (buf.readUInt32LE(start) !== MH_MAGIC_64) return false;
    const ncmds = buf.readUInt32LE(start + 16);
    let off = start + 32;
    for (let i = 0; i < ncmds; i++) {
        const cmd = buf.readUInt32LE(off);
        const size = buf.readUInt32LE(off + 4);
        if (cmd === LC_UUID) {
            const cpu = buf.readUInt32LE(start + 4);
            const uuid = crypto.createHash('sha256').update(`${seed}:${cpu}`).digest().subarray(0, 16);
            uuid[6] = (uuid[6] & 0x0f) | 0x40;
            uuid[8] = (uuid[8] & 0x3f) | 0x80;
            uuid.copy(buf, off + 8);
            return true;
        }
        off += size;
    }
    return false;
}

function rotate(file, seed) {
    const buf = fs.readFileSync(file);
    let patched = false;
    if (buf.readUInt32BE(0) === FAT_MAGIC) {
        const narch = buf.readUInt32BE(4);
        for (let i = 0; i < narch; i++) {
            patched = patchSlice(buf, buf.readUInt32BE(8 + i * 20 + 8), seed) || patched;
        }
    } else {
        patched = patchSlice(buf, 0, seed);
    }
    if (!patched) throw new Error(`No LC_UUID found in ${file}`);
    fs.writeFileSync(file, buf);
}

function rotateApp(appPath, appId) {
    const frameworks = path.join(appPath, 'Contents', 'Frameworks');
    const bundles = [appPath, ...fs.readdirSync(frameworks)
        .filter(n => n.endsWith('.app'))
        .map(n => path.join(frameworks, n))];
    bundles.forEach(bundle => {
        const name = path.basename(bundle, '.app');
        rotate(path.join(bundle, 'Contents', 'MacOS', name), `${appId}:${name}`);
    });
}

exports.default = async function afterPack(context) {
    if (context.electronPlatformName !== 'darwin') return;
    const { productFilename, id } = context.packager.appInfo;
    rotateApp(path.join(context.appOutDir, `${productFilename}.app`), id);
};

if (require.main === module) {
    const [appPath, appId] = process.argv.slice(2);
    if (!appPath || !appId) {
        console.error('Usage: node build/rotate_uuid.js <App.app> <appId>');
        process.exit(1);
    }
    rotateApp(appPath, appId);
}
