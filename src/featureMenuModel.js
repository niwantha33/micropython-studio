'use strict';

const { hints } = require('./studioActions');
const prefix = 'micropython-ide.';
const groups = {
    "Project": [
        "setupEnvironment",
        "repairEnvironment",
        "createNewProject",
        "openExistingProjectFolder",
        "openMcuConfig"
    ],
    "Files & Sync": [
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
        "saveLocalToDevice",
        "enableFileAutoSync",
        "disableFileAutoSync",
        "stopAllFileAutoSync",
        "showFileSyncStatus",
        "compareFileWithMcu",
        "manageDeviceBackups",
        "backupMcuFilesystem",
        "openMcuFilesystemBackups",
        "browseMcuFilesystemBackups",
        "uploadFileCopies",
        "downloadDeviceFileCopy"
    ],
    "Device & Firmware": [
        "refreshMcuFolder",
        "updateDevicePort",
        "openShell",
        "disconnectDeviceShell",
        "openWebReplTerminal",
        "openDeviceDashboard",
        "refreshMcuSidebar",
        "showDeviceConnectionStatus",
        "hardResetDevice",
        "flashFirmware",
        "downloadFirmware"
    ],
    "Run & Simulation": [
        "chooseRunTarget",
        "chooseRunPort",
        "quickRun",
        "mountMainFolder",
        "runThisScriptOnMcuConsole",
        "stopRun",
        "selectSimulatorTarget",
        "startSimulator",
        "openSimulatorBoard",
        "stopSimulator"
    ],
    "Debug & Runtime": [
        "startDebug",
        "connectSharedSerial",
        "disconnectSharedSerial",
        "confirmSharedSerialReset",
        "configureNativeDebug",
        "configureDebugAdapter",
        "flashDebugFirmware",
        "showDebuggerDetails",
        "openLegacyDebugPanel",
        "openMcuRuntimeTool",
        "openMemoryAnalyzer",
        "verifyDeviceMain"
    ],
    "Tools & Analysis": [
        "installPackage",
        "compileToBytecode",
        "generateFlowchart",
        "checkPythonSyntax",
        "togglePythonSyntax"
    ],
    "AI & Help": [
        "enterAiAssistance",
        "searchStudioFeatures",
        "openStudioSettings",
        "openAnnouncementCenter",
        "dismissAnnouncementCenter",
        "openStudioHelp"
    ]
};
const groupIcons = {
    "Project": "project",
    "Files & Sync": "files",
    "Device & Firmware": "circuit-board",
    "Run & Simulation": "play-circle",
    "Debug & Runtime": "debug-alt",
    "Tools & Analysis": "tools",
    "AI & Help": "hubot"
};
const quickActions = [
    { id: 'showDeviceConnectionStatus', label: 'Connection Status', icon: 'radio-tower' },
    {
        "id": "createNewProject",
        "label": "New Project",
        "icon": "new-file"
    },
    {
        "id": "openExistingProjectFolder",
        "label": "Open Project",
        "icon": "folder-opened"
    },
    {
        "id": "refreshMcuFolder",
        "label": "Detect & Connect Board",
        "icon": "plug"
    },
    {
        "id": "openFileManager",
        "label": "Files & Sync",
        "icon": "files"
    },
    {
        "id": "openShell",
        "label": "Open Shell / REPL",
        "icon": "terminal"
    },
    {
        "id": "quickRun",
        "label": "Run Current Script",
        "icon": "play"
    },
    {
        "id": "startDebug",
        "label": "Start Debug",
        "icon": "debug-alt"
    },
    {
        "id": "stopRun",
        "label": "Stop Script",
        "icon": "debug-stop"
    },
    {
        id: 'hardResetDevice', label: 'Reset Board…', icon: 'debug-restart'
    },
    { id: 'installPackage', label: 'Install Package…', icon: 'package' },
    { id: 'configureDebugAdapter', label: 'Choose Debug Port…', icon: 'plug' },
    { id: 'disconnectDeviceShell', label: 'Disconnect Shell', icon: 'debug-disconnect' },
    {
        "id": "openDeviceDashboard",
        "label": "Device Dashboard",
        "icon": "dashboard"
    },
    {
        "id": "saveLocalToDevice",
        "label": "Save File to MCU",
        "icon": "cloud-upload"
    },
    {
        "id": "compareFileWithMcu",
        "label": "Compare with MCU",
        "icon": "diff"
    },
    {
        "id": "showFileSyncStatus",
        "label": "Auto Sync Status",
        "icon": "sync"
    },
    {
        "id": "manageDeviceBackups",
        "label": "Backup & Recovery",
        "icon": "history"
    },
    {
        "id": "checkPythonSyntax",
        "label": "Check Syntax",
        "icon": "check"
    },
    {
        "id": "flashFirmware",
        "label": "Firmware Manager",
        "icon": "flame"
    },
    {
        "id": "searchStudioFeatures",
        "label": "All Studio Features",
        "icon": "search"
    }
];
const contextual = {
    "readDeviceFile": "device",
    "renameDeviceFile": "device",
    "deleteDeviceFile": "device",
    "deleteDeviceFolder": "device",
    "uploadFolderToDevice": "local",
    "openMcuRuntimeTool": "runtime"
};

const routes = {
    device: { command: prefix + 'openFileManager', label: 'Device Files context', hint: 'Choose the action from the file or folder context menu in Device Files.' },
    local: { command: 'workbench.view.explorer', label: 'Local Explorer context', hint: 'Choose the action from the local folder context menu.' },
    runtime: { command: 'workbench.view.debug', label: 'MCU Runtime context', hint: 'Choose a tool in the MCU Runtime view.' }
};

function buildCatalog(commands) {
    const byId = new Map(commands.map(command => [command.command, command]));
    const seen = new Set();
    const entries = [];
    for (const [group, members] of Object.entries(groups)) {
        for (const id of members) {
            const command = byId.get(prefix + id);
            if (!command || seen.has(id)) throw new Error('Invalid Studio feature catalog: ' + id);
            seen.add(id);
            const route = routes[contextual[id]];
            entries.push({
                id, group, title: command.title.replace(/^MicroPython: /, ''),
                icon: command.icon, scope: route?.label || '',
                hint: route?.hint || hints[id] || command.title,
                target: route?.command || command.command
            });
        }
    }
    if (entries.length !== commands.length) throw new Error('Studio feature catalog does not cover the command manifest.');
    return entries;
}

function quickCatalog(entries) {
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    return quickActions.map(action => {
        const entry = byId.get(action.id);
        if (!entry || entry.scope) throw new Error('Invalid quick action: ' + action.id);
        return { ...entry, title: action.label, quickIcon: action.icon };
    });
}

function isFullToolbar(mode) { return mode === 'full'; }

module.exports = { prefix, groups, groupIcons, contextual, quickActions, buildCatalog, quickCatalog, isFullToolbar };
