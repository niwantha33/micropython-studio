'use strict';

const vscode = require('vscode');
const manifest = require('../package.json');
const prefix = 'micropython-ide.';
const groups = {
    "Project & Files": [
        "setupEnvironment",
        "createNewProject",
        "openExistingProjectFolder",
        "openFileManager",
        "refreshDeviceFiles",
        "editDeviceFile",
        "readDeviceFile",
        "newDeviceFolder",
        "renameDeviceFile",
        "deleteDeviceFile",
        "deleteDeviceFolder",
        "uploadFileToDevice",
        "uploadFolderToDevice",
        "uploadToDeviceFolder",
        "uploadProjectToDevice",
        "downloadFromDevice",
        "verifyDeviceMain"
    ],
    "Device & Firmware": [
        "refreshMcuFolder",
        "updateDevicePort",
        "openShell",
        "openDeviceDashboard",
        "openMcuConfig",
        "refreshMcuSidebar",
        "hardResetDevice",
        "flashFirmware",
        "downloadFirmware"
    ],
    "Run & Simulation": [
        "chooseRunTarget",
        "mountMainFolder",
        "runThisScriptOnMcuConsole",
        "stopRun",
        "startSimulator",
        "stopSimulator"
    ],
    "Debug & Runtime": [
        "startDebug",
        "configureNativeDebug",
        "configureDebugAdapter",
        "flashDebugFirmware",
        "showDebuggerDetails",
        "openLegacyDebugPanel",
        "openMcuRuntimeTool",
        "openMemoryAnalyzer"
    ],
    "Tools & AI": [
        "installPackage",
        "compileToBytecode",
        "generateFlowchart",
        "enterAiAssistance"
    ]
};
const contextual = {
    "readDeviceFile": "device",
    "renameDeviceFile": "device",
    "deleteDeviceFile": "device",
    "deleteDeviceFolder": "device",
    "uploadFolderToDevice": "local"
};

function registerFeatureMenu(context) {
    const commands = new Map(manifest.contributes.commands.map(c => [c.command, c]));
    const provider = {
        getChildren(node) {
            return node ? (groups[node.group] || []).map(id => ({ id })) :
                Object.keys(groups).map(group => ({ group }));
        },
        getTreeItem(node) {
            if (node.group) return new vscode.TreeItem(node.group, vscode.TreeItemCollapsibleState.Collapsed);
            const command = commands.get(prefix + node.id);
            const item = new vscode.TreeItem(command.title.replace(/^MicroPython: /, ''));
            const scope = contextual[node.id];
            if (scope) {
                item.description = scope === 'device' ? 'Device Files context' : 'Local Explorer context';
                item.tooltip = 'Use the context menu on the corresponding file or folder.';
                item.command = { command: prefix + 'openFileManager', title: 'Open File Manager' };
            } else {
                item.command = { command: command.command, title: command.title };
            }
            return item;
        }
    };
    context.subscriptions.push(vscode.window.registerTreeDataProvider('micropython-ide-feature-menu', provider));
}
module.exports = { groups, contextual, registerFeatureMenu };
