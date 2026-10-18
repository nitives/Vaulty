"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.writeJsonFile = writeJsonFile;
const node_fs_1 = __importDefault(require("node:fs"));
const node_crypto_1 = require("node:crypto");
/** Replace a JSON file only after its complete contents are written. */
function writeJsonFile(filePath, value) {
    const temporaryPath = `${filePath}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        node_fs_1.default.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
            flag: "wx",
        });
        node_fs_1.default.renameSync(temporaryPath, filePath);
    }
    finally {
        node_fs_1.default.rmSync(temporaryPath, { force: true });
    }
}
