'use strict';

const hints = {
    openSimulatorBoard: 'Show the selected virtual board and its current simulator session status.',
    openAnnouncementCenter: 'Read Studio news, board spotlights and optional sponsored announcements.',
    refreshMcuFolder: 'Find your board and open Shell. Connecting stops startup code.',
    openShell: 'Type Python commands on the board. Opening a new connection stops startup code.',
    openFileManager: 'Drag local files onto a board folder to upload. Drag board files to the download area to save copies.',
    quickRun: 'Run the current file using the selected target.',
    startDebug: 'Attach the debugger. For ESP32-C3 shared USB, use Connect Shared Serial Debugger.',
    configureDebugAdapter: 'Choose the second USB port on boards with a separate debugger.',
    stopRun: 'Stop the program without resetting the board.',
    hardResetDevice: 'Restart the board. Unsaved program state will be lost.',
    installPackage: 'Choose a library and follow the backup and installation prompts.',
    flashFirmware: 'Choose firmware or recover files. Automatic flashing and erasing are disabled.',
    showDeviceConnectionStatus: 'Check connection status, change ports or reopen Shell.',
    disconnectDeviceShell: 'Release the USB port so another tool can use it.'
};

function unavailable(id, policy, state) {
    if (id === 'openShell' && !policy.shell) return policy.reason || 'Select a board first.';
    if (id === 'quickRun' && !policy.run) return 'Select a board first.';
    if (['stopRun', 'startDebug', 'configureDebugAdapter'].includes(id) && !policy.direct)
        return 'Select a MicroPython USB port first.';
    if (['installPackage', 'hardResetDevice'].includes(id) && state.transport === 'none') return 'Select a board first.';
    if (['openShell', 'stopRun'].includes(id) && ['transition', 'suspended'].includes(state.state))
        return 'Wait for the USB connection to return.';
    if (['quickRun', 'hardResetDevice', 'installPackage', 'startDebug'].includes(id) &&
        ['connecting','transition','suspended','busy'].includes(state.state)) return 'Wait for the board to finish.';
    if (['quickRun','installPackage','hardResetDevice'].includes(id) && ['running','debug'].includes(state.state))
        return 'Stop the program or end debugging first.';
    return '';
}

module.exports = { hints, unavailable };
