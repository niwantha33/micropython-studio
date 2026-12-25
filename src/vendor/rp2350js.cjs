"use strict";
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// node_modules/rp2350js/dist/cjs/gpio-pin.js
var require_gpio_pin = __commonJS({
  "node_modules/rp2350js/dist/cjs/gpio-pin.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.GPIOPin = exports2.FUNCTION_PIO2 = exports2.FUNCTION_PIO1 = exports2.FUNCTION_PIO0 = exports2.FUNCTION_SIO = exports2.FUNCTION_PWM = exports2.GPIOPinState = void 0;
    var GPIOPinState;
    (function(GPIOPinState2) {
      GPIOPinState2[GPIOPinState2["Low"] = 0] = "Low";
      GPIOPinState2[GPIOPinState2["High"] = 1] = "High";
      GPIOPinState2[GPIOPinState2["Input"] = 2] = "Input";
      GPIOPinState2[GPIOPinState2["InputPullUp"] = 3] = "InputPullUp";
      GPIOPinState2[GPIOPinState2["InputPullDown"] = 4] = "InputPullDown";
    })(GPIOPinState || (exports2.GPIOPinState = GPIOPinState = {}));
    exports2.FUNCTION_PWM = 4;
    exports2.FUNCTION_SIO = 5;
    exports2.FUNCTION_PIO0 = 6;
    exports2.FUNCTION_PIO1 = 7;
    exports2.FUNCTION_PIO2 = 8;
    function applyOverride(value, overrideType) {
      switch (overrideType) {
        case 0:
          return value;
        case 1:
          return !value;
        case 2:
          return false;
        case 3:
          return true;
      }
      console.error("applyOverride received invalid override type", overrideType);
      return value;
    }
    var IRQ_EDGE_HIGH = 1 << 3;
    var IRQ_EDGE_LOW = 1 << 2;
    var IRQ_LEVEL_HIGH = 1 << 1;
    var IRQ_LEVEL_LOW = 1 << 0;
    var GPIOPin = class {
      constructor(rp2040, index, name = index.toString()) {
        this.rp2040 = rp2040;
        this.index = index;
        this.name = name;
        this.rawInputValue = false;
        this.lastValue = GPIOPinState.Input;
        this.ctrl = 31;
        this.padValue = 54;
        this.irqEnableMask = 0;
        this.irqForceMask = 0;
        this.irqStatus = 0;
        this.listeners = /* @__PURE__ */ new Set();
      }
      get rawInterrupt() {
        return !!(this.irqStatus & this.irqEnableMask | this.irqForceMask);
      }
      get isSlewFast() {
        return !!(this.padValue & 1);
      }
      get schmittEnabled() {
        return !!(this.padValue & 2);
      }
      get pulldownEnabled() {
        return !!(this.padValue & 4);
      }
      get pullupEnabled() {
        return !!(this.padValue & 8);
      }
      get driveStrength() {
        return this.padValue >> 4 & 3;
      }
      get inputEnable() {
        return !!(this.padValue & 64);
      }
      get outputDisable() {
        return !!(this.padValue & 128);
      }
      get functionSelect() {
        return this.ctrl & 31;
      }
      get outputOverride() {
        return this.ctrl >> 8 & 3;
      }
      get outputEnableOverride() {
        return this.ctrl >> 12 & 3;
      }
      get inputOverride() {
        return this.ctrl >> 16 & 3;
      }
      get irqOverride() {
        return this.ctrl >> 28 & 3;
      }
      get inputValue() {
        return applyOverride(this.rawInputValue && this.inputEnable, this.inputOverride);
      }
      get irqValue() {
        return applyOverride(this.rawInterrupt, this.irqOverride);
      }
      get outputEnable() {
        return applyOverride(this.rp2040.gpioRawOutputEnable(this.index), this.outputEnableOverride);
      }
      get outputValue() {
        return applyOverride(this.rp2040.gpioRawOutputValue(this.index), this.outputOverride);
      }
      /**
       * Returns the STATUS register value for the pin, as outlined in section 2.19.6 of the datasheet
       */
      get status() {
        const irqToProc = this.irqValue ? 1 << 26 : 0;
        const irqFromPad = this.rawInterrupt ? 1 << 24 : 0;
        const inToPeri = this.inputValue ? 1 << 19 : 0;
        const inFromPad = this.rawInputValue ? 1 << 17 : 0;
        const oeToPad = this.outputEnable ? 1 << 13 : 0;
        const oeFromPeri = this.rp2040.gpioRawOutputEnable(this.index) ? 1 << 12 : 0;
        const outToPad = this.outputValue ? 1 << 9 : 0;
        const outFromPeri = this.rp2040.gpioRawOutputValue(this.index) ? 1 << 8 : 0;
        return irqToProc | irqFromPad | inToPeri | inFromPad | oeToPad | oeFromPeri | outToPad | outFromPeri;
      }
      get value() {
        if (this.outputEnable) {
          return this.outputValue ? GPIOPinState.High : GPIOPinState.Low;
        } else {
          if (this.pulldownEnabled) {
            return GPIOPinState.InputPullDown;
          }
          if (this.pullupEnabled) {
            return GPIOPinState.InputPullUp;
          }
          return GPIOPinState.Input;
        }
      }
      setInputValue(value) {
        this.rawInputValue = value;
        const prevIrqValue = this.irqValue;
        if (value && this.inputEnable) {
          this.irqStatus |= IRQ_EDGE_HIGH | IRQ_LEVEL_HIGH;
          this.irqStatus &= ~IRQ_LEVEL_LOW;
        } else {
          this.irqStatus |= IRQ_EDGE_LOW | IRQ_LEVEL_LOW;
          this.irqStatus &= ~IRQ_LEVEL_HIGH;
        }
        if (this.irqValue !== prevIrqValue) {
          this.rp2040.updateIOInterrupt();
        }
        this.rp2040.gpioInputValueHasBeenSet(this.index);
      }
      checkForUpdates() {
        const { lastValue, value } = this;
        if (value !== lastValue) {
          this.lastValue = value;
          for (const listener of this.listeners) {
            listener(value, lastValue);
          }
        }
      }
      refreshInput() {
        this.setInputValue(this.rawInputValue);
      }
      updateIRQValue(value) {
        if (value & IRQ_EDGE_LOW && this.irqStatus & IRQ_EDGE_LOW) {
          this.irqStatus &= ~IRQ_EDGE_LOW;
          this.rp2040.updateIOInterrupt();
        }
        if (value & IRQ_EDGE_HIGH && this.irqStatus & IRQ_EDGE_HIGH) {
          this.irqStatus &= ~IRQ_EDGE_HIGH;
          this.rp2040.updateIOInterrupt();
        }
      }
      addListener(callback) {
        this.listeners.add(callback);
        return () => this.listeners.delete(callback);
      }
    };
    exports2.GPIOPin = GPIOPin;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/peripheral.js
var require_peripheral = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/peripheral.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.UnimplementedPeripheral = exports2.BasePeripheral = void 0;
    exports2.atomicUpdate = atomicUpdate;
    var ATOMIC_NORMAL = 0;
    var ATOMIC_XOR = 1;
    var ATOMIC_SET = 2;
    var ATOMIC_CLEAR = 3;
    function atomicUpdate(currentValue, atomicType, newValue) {
      switch (atomicType) {
        case ATOMIC_XOR:
          return currentValue ^ newValue;
        case ATOMIC_SET:
          return currentValue | newValue;
        case ATOMIC_CLEAR:
          return currentValue & ~newValue;
        default:
          console.warn("Atomic update called with invalid writeType", atomicType);
          return newValue;
      }
    }
    var BasePeripheral = class {
      constructor(rp2040, name) {
        this.rp2040 = rp2040;
        this.name = name;
        this.rawWriteValue = 0;
      }
      readUint32(offset) {
        this.warn(`Unimplemented peripheral read from ${offset.toString(16)}`);
        if (offset > 4096) {
          this.warn("Unimplemented read from peripheral in the atomic operation region");
        }
        return 4294967295;
      }
      readUint32ViaCore(offset, core) {
        this.warn(`Unimplemented peripheral readvia ${core} from 0x${offset.toString(16)}`);
        return 4294967295;
      }
      writeUint32(offset, value) {
        this.warn(`Unimplemented peripheral write to 0x${offset.toString(16)}: ${value}`);
      }
      writeUint32ViaCore(offset, value, core) {
        this.warn(`Unimplemented peripheral write via ${core} to 0x${offset.toString(16)}: ${value}`);
      }
      writeUint32Atomic(offset, value, atomicType) {
        this.rawWriteValue = value;
        const newValue = atomicType != ATOMIC_NORMAL ? atomicUpdate(this.readUint32(offset), atomicType, value) : value;
        this.writeUint32(offset, newValue);
      }
      debug(msg) {
        this.rp2040.logger.debug(this.name, msg);
      }
      info(msg) {
        this.rp2040.logger.info(this.name, msg);
      }
      warn(msg) {
        this.rp2040.logger.warn(this.name, msg);
      }
      error(msg) {
        this.rp2040.logger.error(this.name, msg);
      }
    };
    exports2.BasePeripheral = BasePeripheral;
    var UnimplementedPeripheral = class extends BasePeripheral {
    };
    exports2.UnimplementedPeripheral = UnimplementedPeripheral;
  }
});

// node_modules/rp2350js/dist/cjs/utils/fifo.js
var require_fifo = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/fifo.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.FIFO = void 0;
    var FIFO = class {
      constructor(size) {
        this.start = 0;
        this.used = 0;
        this.buffer = new Uint32Array(size);
      }
      get size() {
        return this.buffer.length;
      }
      get itemCount() {
        return this.used;
      }
      push(value) {
        const { length } = this.buffer;
        const { start, used } = this;
        if (this.used < length) {
          this.buffer[(start + used) % length] = value;
          this.used++;
        }
      }
      pull() {
        const { start, used } = this;
        const { length } = this.buffer;
        if (used) {
          this.start = (start + 1) % length;
          this.used--;
          return this.buffer[start];
        }
        return 0;
      }
      peek() {
        return this.used ? this.buffer[this.start] : 0;
      }
      reset() {
        this.used = 0;
      }
      get empty() {
        return this.used == 0;
      }
      get full() {
        return this.used === this.buffer.length;
      }
      get items() {
        const { start, used, buffer } = this;
        const { length } = buffer;
        const result = [];
        for (let i = 0; i < used; i++) {
          result[i] = buffer[(start + i) % length];
        }
        return result;
      }
    };
    exports2.FIFO = FIFO;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/i2c.js
var require_i2c = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/i2c.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPI2C = exports2.I2CSpeed = exports2.I2CMode = void 0;
    var fifo_1 = require_fifo();
    var peripheral_12 = require_peripheral();
    var IC_CON = 0;
    var IC_TAR = 4;
    var IC_SAR = 8;
    var IC_DATA_CMD = 16;
    var IC_SS_SCL_HCNT = 20;
    var IC_SS_SCL_LCNT = 24;
    var IC_FS_SCL_HCNT = 28;
    var IC_FS_SCL_LCNT = 32;
    var IC_INTR_STAT = 44;
    var IC_INTR_MASK = 48;
    var IC_RAW_INTR_STAT = 52;
    var IC_RX_TL = 56;
    var IC_TX_TL = 60;
    var IC_CLR_INTR = 64;
    var IC_CLR_RX_UNDER = 68;
    var IC_CLR_RX_OVER = 72;
    var IC_CLR_TX_OVER = 76;
    var IC_CLR_RD_REQ = 80;
    var IC_CLR_TX_ABRT = 84;
    var IC_CLR_RX_DONE = 88;
    var IC_CLR_ACTIVITY = 92;
    var IC_CLR_STOP_DET = 96;
    var IC_CLR_START_DET = 100;
    var IC_CLR_GEN_CALL = 104;
    var IC_ENABLE = 108;
    var IC_STATUS = 112;
    var IC_TXFLR = 116;
    var IC_RXFLR = 120;
    var IC_TX_ABRT_SOURCE = 128;
    var IC_COMP_PARAM_1 = 244;
    var IC_COMP_VERSION = 248;
    var IC_COMP_TYPE = 252;
    var STOP_DET_IF_MASTER_ACTIVE = 1 << 10;
    var RX_FIFO_FULL_HLD_CTRL = 1 << 9;
    var TX_EMPTY_CTRL = 1 << 8;
    var STOP_DET_IFADDRESSED = 1 << 7;
    var IC_SLAVE_DISABLE = 1 << 6;
    var IC_RESTART_EN = 1 << 5;
    var IC_10BITADDR_MASTER = 1 << 4;
    var IC_10BITADDR_SLAVE = 1 << 3;
    var SPEED_SHIFT = 1;
    var SPEED_MASK = 3;
    var MASTER_MODE = 1 << 0;
    var SPECIAL = 1 << 11;
    var GC_OR_START = 1 << 10;
    var SLV_ACTIVITY = 1 << 6;
    var MST_ACTIVITY = 1 << 5;
    var RFF = 1 << 4;
    var RFNE = 1 << 3;
    var TFE = 1 << 2;
    var TFNF = 1 << 1;
    var ACTIVITY = 1 << 0;
    var TX_CMD_BLOCK = 1 << 2;
    var ABORT = 1 << 1;
    var ENABLE = 1 << 0;
    var TX_FLUSH_CNT_MASK = 511;
    var TX_FLUSH_CNT_SHIFT = 23;
    var ABRT_USER_ABRT = 1 << 16;
    var ABRT_SLVRD_INT = 1 << 15;
    var ABRT_SLV_ARBLOST = 1 << 14;
    var ABRT_SLVFLUSH_TXFIFO = 1 << 13;
    var ARB_LOST = 1 << 12;
    var ABRT_MASTER_DIS = 1 << 11;
    var ABRT_10B_RD_NORSTRT = 1 << 10;
    var ABRT_SBYTE_NORSTRT = 1 << 9;
    var ABRT_HS_NORSTRT = 1 << 8;
    var ABRT_SBYTE_ACKDET = 1 << 7;
    var ABRT_HS_ACKDET = 1 << 6;
    var ABRT_GCALL_READ = 1 << 5;
    var ABRT_GCALL_NOACK = 1 << 4;
    var ABRT_TXDATA_NOACK = 1 << 3;
    var ABRT_10ADDR2_NOACK = 1 << 2;
    var ABRT_10ADDR1_NOACK = 1 << 1;
    var ABRT_7B_ADDR_NOACK = 1 << 0;
    var I2CMode;
    (function(I2CMode2) {
      I2CMode2[I2CMode2["Write"] = 0] = "Write";
      I2CMode2[I2CMode2["Read"] = 1] = "Read";
    })(I2CMode || (exports2.I2CMode = I2CMode = {}));
    var I2CSpeed;
    (function(I2CSpeed2) {
      I2CSpeed2[I2CSpeed2["Invalid"] = 0] = "Invalid";
      I2CSpeed2[I2CSpeed2["Standard"] = 1] = "Standard";
      I2CSpeed2[I2CSpeed2["FastMode"] = 2] = "FastMode";
      I2CSpeed2[I2CSpeed2["HighSpeedMode"] = 3] = "HighSpeedMode";
    })(I2CSpeed || (exports2.I2CSpeed = I2CSpeed = {}));
    var I2CState;
    (function(I2CState2) {
      I2CState2[I2CState2["Idle"] = 0] = "Idle";
      I2CState2[I2CState2["Start"] = 1] = "Start";
      I2CState2[I2CState2["Connect"] = 2] = "Connect";
      I2CState2[I2CState2["Connected"] = 3] = "Connected";
      I2CState2[I2CState2["Stop"] = 4] = "Stop";
    })(I2CState || (I2CState = {}));
    var R_RESTART_DET = 1 << 12;
    var R_GEN_CALL = 1 << 11;
    var R_START_DET = 1 << 10;
    var R_STOP_DET = 1 << 9;
    var R_ACTIVITY = 1 << 8;
    var R_RX_DONE = 1 << 7;
    var R_TX_ABRT = 1 << 6;
    var R_RD_REQ = 1 << 5;
    var R_TX_EMPTY = 1 << 4;
    var R_TX_OVER = 1 << 3;
    var R_RX_FULL = 1 << 2;
    var R_RX_OVER = 1 << 1;
    var R_RX_UNDER = 1 << 0;
    var FIRST_DATA_BYTE = 1 << 10;
    var RESTART = 1 << 10;
    var STOP = 1 << 9;
    var CMD = 1 << 8;
    var RPI2C = class extends peripheral_12.BasePeripheral {
      get intStatus() {
        return this.intRaw & this.intEnable;
      }
      get speed() {
        return this.control >> SPEED_SHIFT & SPEED_MASK;
      }
      get sclLowPeriod() {
        return this.speed === I2CSpeed.Standard ? this.ssClockLowPeriod : this.fsClockLowPeriod;
      }
      get sclHighPeriod() {
        return this.speed === I2CSpeed.Standard ? this.ssClockHighPeriod : this.fsClockHighPeriod;
      }
      get masterBits() {
        return this.control & IC_10BITADDR_MASTER ? 10 : 7;
      }
      constructor(rp2040, name, irq) {
        super(rp2040, name);
        this.irq = irq;
        this.state = I2CState.Idle;
        this.busy = false;
        this.stop = false;
        this.pendingRestart = false;
        this.firstByte = false;
        this.rxFIFO = new fifo_1.FIFO(16);
        this.txFIFO = new fifo_1.FIFO(16);
        this.onStart = () => this.completeStart();
        this.onConnect = () => this.completeConnect(false);
        this.onWriteByte = () => this.completeWrite(false);
        this.onReadByte = () => this.completeRead(255);
        this.onStop = () => this.completeStop();
        this.enable = 0;
        this.rxThreshold = 0;
        this.txThreshold = 0;
        this.control = IC_SLAVE_DISABLE | IC_RESTART_EN | I2CSpeed.FastMode << SPEED_SHIFT | MASTER_MODE;
        this.ssClockHighPeriod = 40;
        this.ssClockLowPeriod = 47;
        this.fsClockHighPeriod = 6;
        this.fsClockLowPeriod = 13;
        this.targetAddress = 85;
        this.slaveAddress = 85;
        this.abortSource = 0;
        this.intRaw = 0;
        this.intEnable = 0;
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.irq, !!this.intStatus);
      }
      clearInterrupts(mask) {
        if (this.intRaw & mask) {
          this.intRaw &= ~mask;
          this.checkInterrupts();
          return 1;
        } else {
          return 0;
        }
      }
      setInterrupts(mask) {
        if (!(this.intRaw & mask)) {
          this.intRaw |= mask;
          this.checkInterrupts();
        }
      }
      abort(reason) {
        this.abortSource &= ~TX_FLUSH_CNT_MASK;
        this.abortSource |= reason | this.txFIFO.itemCount << TX_FLUSH_CNT_SHIFT;
        this.txFIFO.reset();
        this.setInterrupts(R_TX_ABRT);
      }
      nextCommand() {
        const enabled = this.enable & ENABLE;
        const blocked = this.enable & TX_CMD_BLOCK;
        if (this.txFIFO.empty || this.busy || blocked || !enabled) {
          return;
        }
        this.busy = true;
        const restart = !!(this.txFIFO.peek() & RESTART) && !this.pendingRestart && !this.stop;
        if (this.state === I2CState.Idle || restart) {
          this.pendingRestart = restart;
          this.stop = false;
          this.state = I2CState.Start;
          this.onStart(restart);
          return;
        }
        this.pendingRestart = false;
        const cmd = this.txFIFO.pull();
        const readMode = !!(cmd & CMD);
        this.stop = !!(cmd & STOP);
        if (readMode) {
          this.onReadByte(!this.stop);
        } else {
          this.onWriteByte(cmd & 255);
        }
        if (this.txFIFO.itemCount <= this.txThreshold) {
          this.setInterrupts(R_TX_EMPTY);
        }
      }
      pushRX(value) {
        if (this.rxFIFO.full) {
          this.setInterrupts(R_RX_OVER);
          return;
        }
        this.rxFIFO.push(value);
        if (this.rxFIFO.itemCount > this.rxThreshold) {
          this.setInterrupts(R_RX_FULL);
        }
      }
      completeStart() {
        if (this.txFIFO.empty || this.state !== I2CState.Start || this.stop) {
          this.onStop();
          return;
        }
        const mode = this.txFIFO.peek() & CMD ? I2CMode.Read : I2CMode.Write;
        this.state = I2CState.Connect;
        this.setInterrupts(R_START_DET);
        const addressMask = this.masterBits === 10 ? 1023 : 255;
        this.onConnect(this.targetAddress & addressMask, mode);
      }
      completeConnect(ack, nackByte = 0) {
        if (!ack || this.stop) {
          if (!ack) {
            if (!this.targetAddress) {
              this.abort(ABRT_GCALL_NOACK);
            } else if (this.control & IC_10BITADDR_MASTER) {
              this.abort(nackByte === 0 ? ABRT_10ADDR1_NOACK : ABRT_10ADDR2_NOACK);
            } else {
              this.abort(ABRT_7B_ADDR_NOACK);
            }
          }
          this.state = I2CState.Stop;
          this.onStop();
          return;
        }
        this.state = I2CState.Connected;
        this.busy = false;
        this.firstByte = true;
        this.nextCommand();
      }
      completeWrite(ack) {
        if (!ack || this.stop) {
          if (!ack) {
            this.abort(ABRT_TXDATA_NOACK);
          }
          this.state = I2CState.Stop;
          this.onStop();
          return;
        }
        this.busy = false;
        this.nextCommand();
      }
      completeRead(value) {
        this.pushRX(value | (this.firstByte ? FIRST_DATA_BYTE : 0));
        if (this.stop) {
          this.state = I2CState.Stop;
          this.onStop();
          return;
        }
        this.firstByte = false;
        this.busy = false;
        this.nextCommand();
      }
      completeStop() {
        this.state = I2CState.Idle;
        this.setInterrupts(R_STOP_DET);
        this.busy = false;
        this.pendingRestart = false;
        if (this.enable & ABORT) {
          this.enable &= ~ABORT;
        } else {
          this.nextCommand();
        }
      }
      arbitrationLost() {
        this.state = I2CState.Idle;
        this.busy = false;
        this.abort(ARB_LOST);
      }
      readUint32(offset) {
        switch (offset) {
          case IC_CON:
            return this.control;
          case IC_TAR:
            return this.targetAddress;
          case IC_SAR:
            return this.slaveAddress;
          case IC_DATA_CMD:
            if (this.rxFIFO.empty) {
              this.setInterrupts(R_RX_UNDER);
              return 0;
            }
            this.clearInterrupts(R_RX_FULL);
            return this.rxFIFO.pull();
          case IC_SS_SCL_HCNT:
            return this.ssClockHighPeriod;
          case IC_SS_SCL_LCNT:
            return this.ssClockLowPeriod;
          case IC_FS_SCL_HCNT:
            return this.fsClockHighPeriod;
          case IC_FS_SCL_LCNT:
            return this.fsClockLowPeriod;
          case IC_INTR_STAT:
            return this.intStatus;
          case IC_INTR_MASK:
            return this.intEnable;
          case IC_RAW_INTR_STAT:
            return this.intRaw;
          case IC_RX_TL:
            return this.rxThreshold;
          case IC_TX_TL:
            return this.txThreshold;
          case IC_CLR_INTR:
            this.abortSource &= ABRT_SBYTE_NORSTRT;
            return this.clearInterrupts(R_RX_UNDER | R_RX_OVER | R_TX_OVER | R_RD_REQ | R_TX_ABRT | R_RX_DONE | R_ACTIVITY | R_STOP_DET | R_START_DET | R_GEN_CALL);
          case IC_CLR_RX_UNDER:
            return this.clearInterrupts(R_RX_UNDER);
          case IC_CLR_RX_OVER:
            return this.clearInterrupts(R_RX_OVER);
          case IC_CLR_TX_OVER:
            return this.clearInterrupts(R_TX_OVER);
          case IC_CLR_RD_REQ:
            return this.clearInterrupts(R_RD_REQ);
          case IC_CLR_TX_ABRT:
            this.abortSource &= ABRT_SBYTE_NORSTRT;
            return this.clearInterrupts(R_TX_ABRT);
          case IC_CLR_RX_DONE:
            return this.clearInterrupts(R_RX_DONE);
          case IC_CLR_ACTIVITY:
            return this.clearInterrupts(R_ACTIVITY);
          case IC_CLR_STOP_DET:
            return this.clearInterrupts(R_STOP_DET);
          case IC_CLR_START_DET:
            return this.clearInterrupts(R_START_DET);
          case IC_CLR_GEN_CALL:
            return this.clearInterrupts(R_GEN_CALL);
          case IC_ENABLE:
            return this.enable;
          case IC_STATUS:
            return (this.state !== I2CState.Idle ? MST_ACTIVITY | ACTIVITY : 0) | (this.rxFIFO.full ? RFF : 0) | (!this.rxFIFO.empty ? RFNE : 0) | (this.txFIFO.empty ? TFE : 0) | (!this.txFIFO.full ? TFNF : 0);
          case IC_TXFLR:
            return this.txFIFO.itemCount;
          case IC_RXFLR:
            return this.rxFIFO.itemCount;
          case IC_TX_ABRT_SOURCE: {
            const value = this.abortSource;
            this.abortSource &= ABRT_SBYTE_NORSTRT;
            return value;
          }
          case IC_COMP_PARAM_1:
            return 0;
          case IC_COMP_VERSION:
            return 842019114;
          case IC_COMP_TYPE:
            return 1146552640;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case IC_CON:
            if ((value >> SPEED_SHIFT & SPEED_MASK) === I2CSpeed.Invalid) {
              value = value & ~(SPEED_MASK << SPEED_SHIFT) | I2CSpeed.HighSpeedMode << SPEED_SHIFT;
            }
            this.control = value;
            return;
          case IC_TAR:
            this.targetAddress = value & 1023;
            return;
          case IC_SAR:
            this.slaveAddress = value & 1023;
            return;
          case IC_DATA_CMD:
            if (this.txFIFO.full) {
              this.setInterrupts(R_TX_OVER);
            } else {
              this.txFIFO.push(value);
              this.clearInterrupts(R_TX_EMPTY);
              this.nextCommand();
            }
            return;
          case IC_SS_SCL_HCNT:
            this.ssClockHighPeriod = value & 65535;
            return;
          case IC_SS_SCL_LCNT:
            this.ssClockLowPeriod = value & 65535;
            return;
          case IC_FS_SCL_HCNT:
            this.fsClockHighPeriod = value & 65535;
            return;
          case IC_FS_SCL_LCNT:
            this.fsClockLowPeriod = value & 65535;
            return;
          case IC_RX_TL:
            this.rxThreshold = value & 255;
            if (this.rxThreshold > this.rxFIFO.size) {
              this.rxThreshold = this.rxFIFO.size;
            }
            return;
          case IC_TX_TL:
            this.txThreshold = value & 255;
            if (this.txThreshold > this.txFIFO.size) {
              this.txThreshold = this.txFIFO.size;
            }
            return;
          case IC_ENABLE:
            value |= this.enable & ABORT;
            if (value & ABORT) {
              if (this.state === I2CState.Idle) {
                value &= ~ABORT;
              } else {
                this.abort(ABRT_USER_ABRT);
                this.stop = true;
              }
            }
            if (!(value & ENABLE)) {
              this.txFIFO.reset();
              this.rxFIFO.reset();
            }
            this.enable = value;
            this.nextCommand();
            return;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPI2C = RPI2C;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/usb.js
var require_usb = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/usb.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPUSBController = void 0;
    var peripheral_12 = require_peripheral();
    var ENDPOINT_COUNT = 16;
    var EP1_IN_CONTROL = 8;
    var EP0_IN_BUFFER_CONTROL = 128;
    var EP0_OUT_BUFFER_CONTROL = 132;
    var EP15_OUT_BUFFER_CONTROL = 252;
    var USB_CTRL_DOUBLE_BUF = 1 << 30;
    var USB_CTRL_INTERRUPT_PER_TRANSFER = 1 << 29;
    var USB_BUF_CTRL_AVAILABLE = 1 << 10;
    var USB_BUF_CTRL_FULL = 1 << 15;
    var USB_BUF_CTRL_LEN_MASK = 1023;
    var USB_BUF1_SHIFT = 16;
    var USB_BUF1_OFFSET = 64;
    var MAIN_CTRL = 64;
    var SIE_STATUS = 80;
    var BUFF_STATUS = 88;
    var BUFF_CPU_SHOULD_HANDLE = 92;
    var USB_MUXING = 116;
    var INTR = 140;
    var INTE = 144;
    var INTF = 148;
    var INTS = 152;
    var SIM_TIMING = 1 << 31;
    var HOST_NDEVICE = 1 << 1;
    var CONTROLLER_EN = 1 << 0;
    var SIE_DATA_SEQ_ERROR = 1 << 31;
    var SIE_ACK_REC = 1 << 30;
    var SIE_STALL_REC = 1 << 29;
    var SIE_NAK_REC = 1 << 28;
    var SIE_RX_TIMEOUT = 1 << 27;
    var SIE_RX_OVERFLOW = 1 << 26;
    var SIE_BIT_STUFF_ERROR = 1 << 25;
    var SIE_CRC_ERROR = 1 << 24;
    var SIE_BUS_RESET = 1 << 19;
    var SIE_TRANS_COMPLETE = 1 << 18;
    var SIE_SETUP_REC = 1 << 17;
    var SIE_CONNECTED = 1 << 16;
    var SIE_RESUME = 1 << 11;
    var SIE_VBUS_OVER_CURR = 1 << 10;
    var SIE_SPEED = 1 << 9;
    var SIE_SUSPENDED = 1 << 4;
    var SIE_LINE_STATE_MASK = 3;
    var SIE_LINE_STATE_SHIFT = 2;
    var SIE_VBUS_DETECTED = 1 << 0;
    var SOFTCON = 1 << 3;
    var TO_DIGITAL_PAD = 1 << 2;
    var TO_EXTPHY = 1 << 1;
    var TO_PHY = 1 << 0;
    var INTR_BUFF_STATUS = 1 << 4;
    var SIELineState;
    (function(SIELineState2) {
      SIELineState2[SIELineState2["SE0"] = 0] = "SE0";
      SIELineState2[SIELineState2["J"] = 1] = "J";
      SIELineState2[SIELineState2["K"] = 2] = "K";
      SIELineState2[SIELineState2["SE1"] = 3] = "SE1";
    })(SIELineState || (SIELineState = {}));
    var SIE_WRITECLEAR_MASK = SIE_DATA_SEQ_ERROR | SIE_ACK_REC | SIE_STALL_REC | SIE_NAK_REC | SIE_RX_TIMEOUT | SIE_RX_OVERFLOW | SIE_BIT_STUFF_ERROR | SIE_CONNECTED | SIE_CRC_ERROR | SIE_BUS_RESET | SIE_TRANS_COMPLETE | SIE_SETUP_REC | SIE_RESUME;
    var USBEndpointAlarm = class {
      constructor(alarm) {
        this.alarm = alarm;
        this.buffers = [];
      }
      schedule(buffer, delayNanos) {
        this.buffers.push(buffer);
        this.alarm.schedule(delayNanos);
      }
    };
    var RPUSBController = class extends peripheral_12.BasePeripheral {
      get intStatus() {
        return this.intRaw & this.intEnable | this.intForce;
      }
      constructor(rp2040, name, usbctrl_irq) {
        super(rp2040, name);
        this.rp2040 = rp2040;
        this.usbctrl_irq = usbctrl_irq;
        this.mainCtrl = 0;
        this.intRaw = 0;
        this.intEnable = 0;
        this.intForce = 0;
        this.sieStatus = 0;
        this.buffStatus = 0;
        this.readDelayMicroseconds = 10;
        this.writeDelayMicroseconds = 10;
        const clock = rp2040.clock;
        this.endpointReadAlarms = [];
        this.endpointWriteAlarms = [];
        for (let i = 0; i < ENDPOINT_COUNT; ++i) {
          this.endpointReadAlarms.push(new USBEndpointAlarm(clock.createAlarm(() => {
            const buffer = this.endpointReadAlarms[i].buffers.shift();
            if (buffer) {
              this.finishRead(i, buffer);
            }
          })));
          this.endpointWriteAlarms.push(new USBEndpointAlarm(clock.createAlarm(() => {
            var _a;
            for (const buffer of this.endpointWriteAlarms[i].buffers) {
              (_a = this.onEndpointWrite) === null || _a === void 0 ? void 0 : _a.call(this, i, buffer);
            }
            this.endpointWriteAlarms[i].buffers = [];
          })));
        }
        this.resetAlarm = clock.createAlarm(() => {
          this.sieStatus |= SIE_BUS_RESET;
          this.sieStatusUpdated();
        });
      }
      readUint32(offset) {
        switch (offset) {
          case MAIN_CTRL:
            return this.mainCtrl;
          case SIE_STATUS:
            return this.sieStatus;
          case BUFF_STATUS:
            return this.buffStatus;
          case BUFF_CPU_SHOULD_HANDLE:
            return 0;
          case INTR:
            return this.intRaw;
          case INTE:
            return this.intEnable;
          case INTF:
            return this.intForce;
          case INTS:
            return this.intStatus;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        var _a, _b;
        switch (offset) {
          case MAIN_CTRL:
            this.mainCtrl = value & (SIM_TIMING | CONTROLLER_EN | HOST_NDEVICE);
            if (value & CONTROLLER_EN && !(value & HOST_NDEVICE)) {
              (_a = this.onUSBEnabled) === null || _a === void 0 ? void 0 : _a.call(this);
            }
            break;
          case BUFF_STATUS:
            this.buffStatus &= ~this.rawWriteValue;
            this.buffStatusUpdated();
            break;
          case USB_MUXING:
            if (value & TO_DIGITAL_PAD && !(value & TO_PHY)) {
              this.sieStatus |= SIE_CONNECTED;
            }
            break;
          case SIE_STATUS:
            this.sieStatus &= ~(this.rawWriteValue & SIE_WRITECLEAR_MASK);
            if (this.rawWriteValue & SIE_BUS_RESET) {
              (_b = this.onResetReceived) === null || _b === void 0 ? void 0 : _b.call(this);
              this.sieStatus &= ~(SIE_LINE_STATE_MASK << SIE_LINE_STATE_SHIFT);
              this.sieStatus |= SIELineState.J << SIE_LINE_STATE_SHIFT | SIE_CONNECTED;
            }
            this.sieStatusUpdated();
            break;
          case INTE:
            this.intEnable = value & 1048575;
            this.checkInterrupts();
            break;
          case INTF:
            this.intForce = value & 1048575;
            this.checkInterrupts();
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
      readEndpointControlReg(endpoint, out) {
        const controlRegOffset = EP1_IN_CONTROL + 8 * (endpoint - 1) + (out ? 4 : 0);
        return this.rp2040.usbDPRAMView.getUint32(controlRegOffset, true);
      }
      getEndpointBufferOffset(endpoint, out) {
        if (endpoint === 0) {
          return 256;
        }
        return this.readEndpointControlReg(endpoint, out) & 65472;
      }
      DPRAMUpdated(offset, value) {
        var _a, _b;
        if (value & USB_BUF_CTRL_AVAILABLE && offset >= EP0_IN_BUFFER_CONTROL && offset <= EP15_OUT_BUFFER_CONTROL) {
          const endpoint = offset - EP0_IN_BUFFER_CONTROL >> 3;
          const bufferOut = offset & 4 ? true : false;
          let doubleBuffer = false;
          let interrupt = true;
          if (endpoint != 0) {
            const control = this.readEndpointControlReg(endpoint, bufferOut);
            doubleBuffer = !!(control & USB_CTRL_DOUBLE_BUF);
            interrupt = !!(control & USB_CTRL_INTERRUPT_PER_TRANSFER);
          }
          if (doubleBuffer && value >> USB_BUF1_SHIFT & USB_BUF_CTRL_AVAILABLE) {
            const bufferLength2 = value >> USB_BUF1_SHIFT & USB_BUF_CTRL_LEN_MASK;
            const bufferOffset2 = this.getEndpointBufferOffset(endpoint, bufferOut) + USB_BUF1_OFFSET;
            this.debug(`Start USB transfer, endPoint=${endpoint}, direction=${bufferOut ? "out" : "in"} buffer=${bufferOffset2.toString(16)} length=${bufferLength2}`);
            value &= ~(USB_BUF_CTRL_AVAILABLE << USB_BUF1_SHIFT);
            this.rp2040.usbDPRAMView.setUint32(offset, value, true);
            if (bufferOut) {
              (_a = this.onEndpointRead) === null || _a === void 0 ? void 0 : _a.call(this, endpoint, bufferLength2);
            } else {
              value &= ~(USB_BUF_CTRL_FULL << USB_BUF1_SHIFT);
              this.rp2040.usbDPRAMView.setUint32(offset, value, true);
              const buffer = this.rp2040.usbDPRAM.slice(bufferOffset2, bufferOffset2 + bufferLength2);
              this.indicateBufferReady(endpoint, false);
              this.endpointWriteAlarms[endpoint].schedule(buffer, this.writeDelayMicroseconds * 1e3);
            }
          }
          const bufferLength = value & USB_BUF_CTRL_LEN_MASK;
          const bufferOffset = this.getEndpointBufferOffset(endpoint, bufferOut);
          this.debug(`Start USB transfer, endPoint=${endpoint}, direction=${bufferOut ? "out" : "in"} buffer=${bufferOffset.toString(16)} length=${bufferLength}`);
          value &= ~USB_BUF_CTRL_AVAILABLE;
          this.rp2040.usbDPRAMView.setUint32(offset, value, true);
          if (bufferOut) {
            (_b = this.onEndpointRead) === null || _b === void 0 ? void 0 : _b.call(this, endpoint, bufferLength);
          } else {
            value &= ~USB_BUF_CTRL_FULL;
            this.rp2040.usbDPRAMView.setUint32(offset, value, true);
            const buffer = this.rp2040.usbDPRAM.slice(bufferOffset, bufferOffset + bufferLength);
            if (interrupt || !doubleBuffer) {
              this.indicateBufferReady(endpoint, false);
            }
            this.endpointWriteAlarms[endpoint].schedule(buffer, this.writeDelayMicroseconds * 1e3);
          }
        }
      }
      endpointReadDone(endpoint, buffer, delay = this.readDelayMicroseconds) {
        this.endpointReadAlarms[endpoint].schedule(buffer, delay * 1e3);
      }
      finishRead(endpoint, buffer) {
        const bufferOffset = this.getEndpointBufferOffset(endpoint, true);
        const bufControlReg = EP0_OUT_BUFFER_CONTROL + endpoint * 8;
        let bufControl = this.rp2040.usbDPRAMView.getUint32(bufControlReg, true);
        const requestedLength = bufControl & USB_BUF_CTRL_LEN_MASK;
        const newLength = Math.min(buffer.length, requestedLength);
        bufControl |= USB_BUF_CTRL_FULL;
        bufControl = bufControl & ~USB_BUF_CTRL_LEN_MASK | newLength & USB_BUF_CTRL_LEN_MASK;
        this.rp2040.usbDPRAMView.setUint32(bufControlReg, bufControl, true);
        this.rp2040.usbDPRAM.set(buffer.subarray(0, newLength), bufferOffset);
        this.indicateBufferReady(endpoint, true);
      }
      checkInterrupts() {
        const { intStatus } = this;
        this.rp2040.setInterrupt(this.usbctrl_irq, !!intStatus);
      }
      resetDevice() {
        this.resetAlarm.schedule(1e7);
      }
      sendSetupPacket(setupPacket) {
        this.rp2040.usbDPRAM.set(setupPacket);
        this.sieStatus |= SIE_SETUP_REC;
        this.sieStatusUpdated();
      }
      indicateBufferReady(endpoint, out) {
        this.buffStatus |= 1 << endpoint * 2 + (out ? 1 : 0);
        this.buffStatusUpdated();
      }
      buffStatusUpdated() {
        if (this.buffStatus) {
          this.intRaw |= INTR_BUFF_STATUS;
        } else {
          this.intRaw &= ~INTR_BUFF_STATUS;
        }
        this.checkInterrupts();
      }
      sieStatusUpdated() {
        const intRegisterMap = [
          [SIE_SETUP_REC, 1 << 16],
          [SIE_RESUME, 1 << 15],
          [SIE_SUSPENDED, 1 << 14],
          [SIE_CONNECTED, 1 << 13],
          [SIE_BUS_RESET, 1 << 12],
          [SIE_VBUS_DETECTED, 1 << 11],
          [SIE_STALL_REC, 1 << 10],
          [SIE_CRC_ERROR, 1 << 9],
          [SIE_BIT_STUFF_ERROR, 1 << 8],
          [SIE_RX_OVERFLOW, 1 << 7],
          [SIE_RX_TIMEOUT, 1 << 6],
          [SIE_DATA_SEQ_ERROR, 1 << 5]
        ];
        for (const [sieBit, intRawBit] of intRegisterMap) {
          if (this.sieStatus & sieBit) {
            this.intRaw |= intRawBit;
          } else {
            this.intRaw &= ~intRawBit;
          }
        }
        this.checkInterrupts();
      }
    };
    exports2.RPUSBController = RPUSBController;
  }
});

// node_modules/rp2350js/dist/cjs/clock/simulation-clock.js
var require_simulation_clock = __commonJS({
  "node_modules/rp2350js/dist/cjs/clock/simulation-clock.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.SimulationClock = exports2.ClockAlarm = void 0;
    var ClockAlarm = class {
      constructor(clock, callback) {
        this.clock = clock;
        this.callback = callback;
        this.next = null;
        this.nanos = 0;
        this.scheduled = false;
      }
      schedule(deltaNanos) {
        if (this.scheduled) {
          this.cancel();
        }
        this.clock.linkAlarm(deltaNanos, this);
      }
      cancel() {
        this.clock.unlinkAlarm(this);
        this.scheduled = false;
      }
    };
    exports2.ClockAlarm = ClockAlarm;
    var SimulationClock = class {
      constructor(frequency = 125e6) {
        this.frequency = frequency;
        this.nextAlarm = null;
        this.nanosCounter = 0;
      }
      get nanos() {
        return this.nanosCounter;
      }
      get micros() {
        return this.nanos / 1e3;
      }
      createAlarm(callback) {
        return new ClockAlarm(this, callback);
      }
      linkAlarm(nanos, alarm) {
        alarm.nanos = this.nanos + nanos;
        let alarmListItem = this.nextAlarm;
        let lastItem = null;
        while (alarmListItem && alarmListItem.nanos < alarm.nanos) {
          lastItem = alarmListItem;
          alarmListItem = alarmListItem.next;
        }
        if (lastItem) {
          lastItem.next = alarm;
          alarm.next = alarmListItem;
        } else {
          this.nextAlarm = alarm;
          alarm.next = alarmListItem;
        }
        alarm.scheduled = true;
        return alarm;
      }
      unlinkAlarm(alarm) {
        let alarmListItem = this.nextAlarm;
        if (!alarmListItem) {
          return false;
        }
        let lastItem = null;
        while (alarmListItem) {
          if (alarmListItem === alarm) {
            if (lastItem) {
              lastItem.next = alarmListItem.next;
            } else {
              this.nextAlarm = alarmListItem.next;
            }
            return true;
          }
          lastItem = alarmListItem;
          alarmListItem = alarmListItem.next;
        }
        return false;
      }
      tick(deltaNanos) {
        const targetNanos = this.nanosCounter + deltaNanos;
        let alarm = this.nextAlarm;
        while (alarm && alarm.nanos <= targetNanos) {
          this.nextAlarm = alarm.next;
          this.nanosCounter = alarm.nanos;
          alarm.callback();
          alarm = this.nextAlarm;
        }
        this.nanosCounter = targetNanos;
      }
      get nanosToNextAlarm() {
        if (this.nextAlarm) {
          return this.nextAlarm.nanos - this.nanos;
        }
        return 0;
      }
    };
    exports2.SimulationClock = SimulationClock;
  }
});

// node_modules/rp2350js/dist/cjs/irq.js
var require_irq = __commonJS({
  "node_modules/rp2350js/dist/cjs/irq.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.MAX_HARDWARE_IRQ = exports2.IRQ = void 0;
    var IRQ;
    (function(IRQ2) {
      IRQ2[IRQ2["TIMER_0"] = 0] = "TIMER_0";
      IRQ2[IRQ2["TIMER_1"] = 1] = "TIMER_1";
      IRQ2[IRQ2["TIMER_2"] = 2] = "TIMER_2";
      IRQ2[IRQ2["TIMER_3"] = 3] = "TIMER_3";
      IRQ2[IRQ2["PWM_WRAP"] = 4] = "PWM_WRAP";
      IRQ2[IRQ2["USBCTRL"] = 5] = "USBCTRL";
      IRQ2[IRQ2["XIP"] = 6] = "XIP";
      IRQ2[IRQ2["PIO0_IRQ0"] = 7] = "PIO0_IRQ0";
      IRQ2[IRQ2["PIO0_IRQ1"] = 8] = "PIO0_IRQ1";
      IRQ2[IRQ2["PIO1_IRQ0"] = 9] = "PIO1_IRQ0";
      IRQ2[IRQ2["PIO1_IRQ1"] = 10] = "PIO1_IRQ1";
      IRQ2[IRQ2["DMA_IRQ0"] = 11] = "DMA_IRQ0";
      IRQ2[IRQ2["DMA_IRQ1"] = 12] = "DMA_IRQ1";
      IRQ2[IRQ2["IO_BANK0"] = 13] = "IO_BANK0";
      IRQ2[IRQ2["IO_QSPI"] = 14] = "IO_QSPI";
      IRQ2[IRQ2["SIO_PROC0"] = 15] = "SIO_PROC0";
      IRQ2[IRQ2["SIO_PROC1"] = 16] = "SIO_PROC1";
      IRQ2[IRQ2["CLOCKS"] = 17] = "CLOCKS";
      IRQ2[IRQ2["SPI0"] = 18] = "SPI0";
      IRQ2[IRQ2["SPI1"] = 19] = "SPI1";
      IRQ2[IRQ2["UART0"] = 20] = "UART0";
      IRQ2[IRQ2["UART1"] = 21] = "UART1";
      IRQ2[IRQ2["ADC_FIFO"] = 22] = "ADC_FIFO";
      IRQ2[IRQ2["I2C0"] = 23] = "I2C0";
      IRQ2[IRQ2["I2C1"] = 24] = "I2C1";
      IRQ2[IRQ2["RTC"] = 25] = "RTC";
    })(IRQ || (exports2.IRQ = IRQ = {}));
    exports2.MAX_HARDWARE_IRQ = IRQ.RTC;
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m0-core.js
var require_cortex_m0_core = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m0-core.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.CortexM0Core = exports2.SYSM_CONTROL = exports2.SYSM_PRIMASK = exports2.SYSM_PSP = exports2.SYSM_MSP = void 0;
    var irq_1 = require_irq();
    var rp2040_12 = require_rp2040();
    var EXC_RESET = 1;
    var EXC_NMI = 2;
    var EXC_HARDFAULT = 3;
    var EXC_SVCALL = 11;
    var EXC_PENDSV = 14;
    var EXC_SYSTICK = 15;
    var SYSM_APSR = 0;
    var SYSM_XPSR = 3;
    var SYSM_IPSR = 5;
    exports2.SYSM_MSP = 8;
    exports2.SYSM_PSP = 9;
    exports2.SYSM_PRIMASK = 16;
    exports2.SYSM_CONTROL = 20;
    var LOWEST_PRIORITY = 4;
    var ExecutionMode;
    (function(ExecutionMode2) {
      ExecutionMode2[ExecutionMode2["Mode_Thread"] = 0] = "Mode_Thread";
      ExecutionMode2[ExecutionMode2["Mode_Handler"] = 1] = "Mode_Handler";
    })(ExecutionMode || (ExecutionMode = {}));
    function signExtend8(value) {
      return value << 24 >> 24;
    }
    function signExtend16(value) {
      return value << 16 >> 16;
    }
    var spRegister = 13;
    var pcRegister = 15;
    var StackPointerBank;
    (function(StackPointerBank2) {
      StackPointerBank2[StackPointerBank2["SPmain"] = 0] = "SPmain";
      StackPointerBank2[StackPointerBank2["SPprocess"] = 1] = "SPprocess";
    })(StackPointerBank || (StackPointerBank = {}));
    var CortexM0Core = class {
      constructor(rp2040, coreLabel, coreNumber) {
        this.rp2040 = rp2040;
        this.coreLabel = coreLabel;
        this.coreNumber = coreNumber;
        this.registers = new Uint32Array(16);
        this.bankedSP = 0;
        this.cycles = 0;
        this.eventRegistered = false;
        this.waiting = false;
        this.N = false;
        this.C = false;
        this.Z = false;
        this.V = false;
        this.breakRewind = 0;
        this.PM = false;
        this.SPSEL = StackPointerBank.SPmain;
        this.nPRIV = false;
        this.currentMode = ExecutionMode.Mode_Thread;
        this.IPSR = 0;
        this.interruptNMIMask = 0;
        this.pendingInterrupts = 0;
        this.enabledInterrupts = 0;
        this.interruptPriorities = [4294967295, 0, 0, 0];
        this.pendingNMI = false;
        this.pendingPendSV = false;
        this.pendingSVCall = false;
        this.pendingSystick = false;
        this.interruptsUpdated = false;
        this.VTOR = 0;
        this.SHPR2 = 0;
        this.SHPR3 = 0;
        this.blTaken = (core, blx) => {
          void core;
          void blx;
        };
        this.SP = 4294967292;
        this.bankedSP = 4294967292;
      }
      get logger() {
        return this.rp2040.logger;
      }
      get coreIndex() {
        return this.coreNumber;
      }
      // SEV (send-event): wake the sibling core if it's sleeping, otherwise latch
      // a pending event so its next WFE returns immediately.
      fireSEV() {
        if (this.otherCore.waiting) {
          this.otherCore.waiting = false;
        } else {
          this.otherCore.eventRegistered = true;
        }
      }
      reset() {
        this.SP = this.rp2040.readUint32(this.VTOR);
        this.PC = this.rp2040.readUint32(this.VTOR + 4) & 4294967294;
        this.cycles = 0;
      }
      get SP() {
        return this.registers[13];
      }
      set SP(value) {
        this.registers[13] = value & ~3;
      }
      get LR() {
        return this.registers[14];
      }
      set LR(value) {
        this.registers[14] = value;
      }
      get PC() {
        return this.registers[15];
      }
      set PC(value) {
        this.registers[15] = value;
      }
      get APSR() {
        return (this.N ? 2147483648 : 0) | (this.Z ? 1073741824 : 0) | (this.C ? 536870912 : 0) | (this.V ? 268435456 : 0);
      }
      set APSR(value) {
        this.N = !!(value & 2147483648);
        this.Z = !!(value & 1073741824);
        this.C = !!(value & 536870912);
        this.V = !!(value & 268435456);
      }
      get xPSR() {
        return this.APSR | this.IPSR | 1 << 24;
      }
      set xPSR(value) {
        this.APSR = value;
        this.IPSR = value & 63;
      }
      checkCondition(cond) {
        let result = false;
        switch (cond >> 1) {
          case 0:
            result = this.Z;
            break;
          case 1:
            result = this.C;
            break;
          case 2:
            result = this.N;
            break;
          case 3:
            result = this.V;
            break;
          case 4:
            result = this.C && !this.Z;
            break;
          case 5:
            result = this.N === this.V;
            break;
          case 6:
            result = this.N === this.V && !this.Z;
            break;
          case 7:
            result = true;
            break;
        }
        return cond & 1 && cond != 15 ? !result : result;
      }
      readUint32(address) {
        return this.rp2040.readUint32(address);
      }
      readUint16(address) {
        return this.rp2040.readUint16(address);
      }
      readUint8(address) {
        return this.rp2040.readUint8(address);
      }
      writeUint32(address, value) {
        this.rp2040.writeUint32(address, value);
      }
      writeUint16(address, value) {
        this.rp2040.writeUint16(address, value);
      }
      writeUint8(address, value) {
        this.rp2040.writeUint8(address, value);
      }
      switchStack(stack) {
        if (this.SPSEL !== stack) {
          const temp = this.SP;
          this.SP = this.bankedSP;
          this.bankedSP = temp;
          this.SPSEL = stack;
        }
      }
      get SPprocess() {
        return this.SPSEL === StackPointerBank.SPprocess ? this.SP : this.bankedSP;
      }
      set SPprocess(value) {
        if (this.SPSEL === StackPointerBank.SPprocess) {
          this.SP = value;
        } else {
          this.bankedSP = value >>> 0;
        }
      }
      get SPmain() {
        return this.SPSEL === StackPointerBank.SPmain ? this.SP : this.bankedSP;
      }
      set SPmain(value) {
        if (this.SPSEL === StackPointerBank.SPmain) {
          this.SP = value;
        } else {
          this.bankedSP = value >>> 0;
        }
      }
      exceptionEntry(exceptionNumber) {
        let framePtr = 0;
        let framePtrAlign = 0;
        if (this.SPSEL && this.currentMode === ExecutionMode.Mode_Thread) {
          framePtrAlign = this.SPprocess & 4 ? 1 : 0;
          this.SPprocess = this.SPprocess - 32 & ~4;
          framePtr = this.SPprocess;
        } else {
          framePtrAlign = this.SPmain & 4 ? 1 : 0;
          this.SPmain = this.SPmain - 32 & ~4;
          framePtr = this.SPmain;
        }
        this.writeUint32(framePtr, this.registers[0]);
        this.writeUint32(framePtr + 4, this.registers[1]);
        this.writeUint32(framePtr + 8, this.registers[2]);
        this.writeUint32(framePtr + 12, this.registers[3]);
        this.writeUint32(framePtr + 16, this.registers[12]);
        this.writeUint32(framePtr + 20, this.LR);
        this.writeUint32(framePtr + 24, this.PC & ~1);
        this.writeUint32(framePtr + 28, this.xPSR & ~(1 << 9) | framePtrAlign << 9);
        if (this.currentMode == ExecutionMode.Mode_Handler) {
          this.LR = 4294967281;
        } else {
          if (!this.SPSEL) {
            this.LR = 4294967289;
          } else {
            this.LR = 4294967293;
          }
        }
        this.currentMode = ExecutionMode.Mode_Handler;
        this.IPSR = exceptionNumber;
        this.switchStack(StackPointerBank.SPmain);
        this.eventRegistered = true;
        const vectorTable = this.VTOR;
        this.PC = this.readUint32(vectorTable + 4 * exceptionNumber);
      }
      exceptionReturn(excReturn) {
        let framePtr = this.SPmain;
        switch (excReturn & 15) {
          case 1:
            this.currentMode = ExecutionMode.Mode_Handler;
            this.switchStack(StackPointerBank.SPmain);
            break;
          case 9:
            this.currentMode = ExecutionMode.Mode_Thread;
            this.switchStack(StackPointerBank.SPmain);
            break;
          case 13:
            framePtr = this.SPprocess;
            this.currentMode = ExecutionMode.Mode_Thread;
            this.switchStack(StackPointerBank.SPprocess);
            break;
        }
        this.registers[0] = this.readUint32(framePtr);
        this.registers[1] = this.readUint32(framePtr + 4);
        this.registers[2] = this.readUint32(framePtr + 8);
        this.registers[3] = this.readUint32(framePtr + 12);
        this.registers[12] = this.readUint32(framePtr + 16);
        this.LR = this.readUint32(framePtr + 20);
        this.PC = this.readUint32(framePtr + 24);
        const psr = this.readUint32(framePtr + 28);
        const framePtrAlign = psr & 1 << 9 ? 4 : 0;
        switch (excReturn & 15) {
          case 1:
            this.SPmain = this.SPmain + 32 | framePtrAlign;
            break;
          case 9:
            this.SPmain = this.SPmain + 32 | framePtrAlign;
            break;
          case 13:
            this.SPprocess = this.SPprocess + 32 | framePtrAlign;
            break;
        }
        this.APSR = psr & 4026531840;
        const forceThread = this.currentMode == ExecutionMode.Mode_Thread && this.nPRIV;
        this.IPSR = forceThread ? 0 : psr & 63;
        this.interruptsUpdated = true;
        this.eventRegistered = true;
      }
      get pendSVPriority() {
        return this.SHPR3 >> 22 & 3;
      }
      get svCallPriority() {
        return this.SHPR2 >>> 30;
      }
      get systickPriority() {
        return this.SHPR3 >>> 30;
      }
      exceptionPriority(n) {
        switch (n) {
          case EXC_RESET:
            return -3;
          case EXC_NMI:
            return -2;
          case EXC_HARDFAULT:
            return -1;
          case EXC_SVCALL:
            return this.svCallPriority;
          case EXC_PENDSV:
            return this.pendSVPriority;
          case EXC_SYSTICK:
            return this.systickPriority;
          default: {
            if (n < 16) {
              return LOWEST_PRIORITY;
            }
            const intNum = n - 16;
            for (let priority = 0; priority < 4; priority++) {
              if (this.interruptPriorities[priority] & 1 << intNum) {
                return priority;
              }
            }
            return LOWEST_PRIORITY;
          }
        }
      }
      get vectPending() {
        if (this.pendingNMI) {
          return EXC_NMI;
        }
        const { svCallPriority, systickPriority, pendSVPriority, pendingInterrupts } = this;
        for (let priority = 0; priority < LOWEST_PRIORITY; priority++) {
          const levelInterrupts = pendingInterrupts & this.interruptPriorities[priority];
          if (this.pendingSVCall && priority === svCallPriority) {
            return EXC_SVCALL;
          }
          if (this.pendingPendSV && priority === pendSVPriority) {
            return EXC_PENDSV;
          }
          if (this.pendingSystick && priority === systickPriority) {
            return EXC_SYSTICK;
          }
          if (levelInterrupts) {
            for (let interruptNumber = 0; interruptNumber < 32; interruptNumber++) {
              if (levelInterrupts & 1 << interruptNumber) {
                return 16 + interruptNumber;
              }
            }
          }
        }
        return 0;
      }
      setInterrupt(irq, value) {
        const irqBit = 1 << irq;
        if (value && !(this.pendingInterrupts & irqBit)) {
          this.pendingInterrupts |= irqBit;
          this.interruptsUpdated = true;
          if (this.waiting && this.checkForInterrupts()) {
            this.waiting = false;
          }
        } else if (!value) {
          this.pendingInterrupts &= ~irqBit;
        }
      }
      checkForInterrupts() {
        const currentPriority = this.waiting ? this.PM ? this.exceptionPriority(this.IPSR) : LOWEST_PRIORITY : Math.min(this.exceptionPriority(this.IPSR), this.PM ? 0 : LOWEST_PRIORITY);
        const interruptSet = this.pendingInterrupts & this.enabledInterrupts;
        const { svCallPriority, systickPriority, pendSVPriority } = this;
        if (this.pendingNMI) {
          this.pendingNMI = false;
          this.exceptionEntry(EXC_NMI);
          return true;
        }
        for (let priority = 0; priority < currentPriority; priority++) {
          const levelInterrupts = interruptSet & this.interruptPriorities[priority];
          if (this.pendingSVCall && priority === svCallPriority) {
            this.pendingSVCall = false;
            this.exceptionEntry(EXC_SVCALL);
            return true;
          }
          if (this.pendingPendSV && priority === pendSVPriority) {
            this.pendingPendSV = false;
            this.exceptionEntry(EXC_PENDSV);
            return true;
          }
          if (this.pendingSystick && priority === systickPriority) {
            this.pendingSystick = false;
            this.exceptionEntry(EXC_SYSTICK);
            return true;
          }
          if (levelInterrupts) {
            for (let interruptNumber = 0; interruptNumber < 32; interruptNumber++) {
              if (levelInterrupts & 1 << interruptNumber) {
                if (interruptNumber > irq_1.MAX_HARDWARE_IRQ) {
                  this.pendingInterrupts &= ~(1 << interruptNumber);
                }
                this.exceptionEntry(16 + interruptNumber);
                return true;
              }
            }
          }
        }
        this.interruptsUpdated = false;
        return false;
      }
      readSpecialRegister(sysm) {
        switch (sysm) {
          case SYSM_APSR:
            return this.APSR;
          case SYSM_XPSR:
            return this.xPSR;
          case SYSM_IPSR:
            return this.IPSR;
          case exports2.SYSM_PRIMASK:
            return this.PM ? 1 : 0;
          case exports2.SYSM_MSP:
            return this.SPmain;
          case exports2.SYSM_PSP:
            return this.SPprocess;
          case exports2.SYSM_CONTROL:
            return (this.SPSEL === StackPointerBank.SPprocess ? 2 : 0) | (this.nPRIV ? 1 : 0);
          default:
            this.logger.warn(this.coreLabel, `MRS with unimplemented SYSm value: ${sysm}`);
            return 0;
        }
      }
      writeSpecialRegister(sysm, value) {
        switch (sysm) {
          case SYSM_APSR:
            this.APSR = value;
            break;
          case SYSM_XPSR:
            this.xPSR = value;
            break;
          case SYSM_IPSR:
            this.IPSR = value;
            break;
          case exports2.SYSM_PRIMASK:
            this.PM = !!(value & 1);
            this.interruptsUpdated = true;
            break;
          case exports2.SYSM_MSP:
            this.SPmain = value;
            break;
          case exports2.SYSM_PSP:
            this.SPprocess = value;
            break;
          case exports2.SYSM_CONTROL:
            this.nPRIV = !!(value & 1);
            if (this.currentMode === ExecutionMode.Mode_Thread) {
              this.switchStack(value & 2 ? StackPointerBank.SPprocess : StackPointerBank.SPmain);
            }
            break;
          default:
            this.logger.warn(this.coreLabel, `MRS with unimplemented SYSm value: ${sysm}`);
            return 0;
        }
      }
      BXWritePC(address) {
        if (this.currentMode == ExecutionMode.Mode_Handler && address >>> 28 == 15) {
          this.exceptionReturn(address & 268435455);
        } else {
          this.PC = address & ~1;
        }
      }
      substractUpdateFlags(minuend, subtrahend) {
        const result = minuend - subtrahend;
        this.N = !!(result & 2147483648);
        this.Z = (result & 4294967295) === 0;
        this.C = minuend >= subtrahend;
        this.V = !!(result & 2147483648) && !(minuend & 2147483648) && !!(subtrahend & 2147483648) || !(result & 2147483648) && !!(minuend & 2147483648) && !(subtrahend & 2147483648);
        return result;
      }
      addUpdateFlags(addend1, addend2) {
        const unsignedSum = addend1 + addend2 >>> 0;
        const signedSum = (addend1 | 0) + (addend2 | 0);
        const result = addend1 + addend2;
        this.N = !!(result & 2147483648);
        this.Z = (result & 4294967295) === 0;
        this.C = result === unsignedSum ? false : true;
        this.V = (result | 0) === signedSum ? false : true;
        return result & 4294967295;
      }
      cyclesIO(addr, write = false) {
        addr = addr >>> 0;
        if (addr >= rp2040_12.SIO_START_ADDRESS && addr < rp2040_12.SIO_START_ADDRESS + 268435456) {
          return 0;
        }
        if (addr >= rp2040_12.APB_START_ADDRESS && addr < rp2040_12.APB_START_ADDRESS + 268435456) {
          return write ? 4 : 3;
        }
        return 1;
      }
      executeInstruction() {
        var _a, _b, _c;
        if (this.waiting) {
          this.cycles++;
          return 1;
        }
        if (this.interruptsUpdated) {
          if (this.checkForInterrupts()) {
            this.waiting = false;
          }
        }
        const opcodePC = this.PC & ~1;
        const opcode = this.readUint16(opcodePC);
        const wideInstruction = opcode >> 12 === 15 || opcode >> 11 === 29;
        const opcode2 = wideInstruction ? this.readUint16(opcodePC + 2) : 0;
        this.PC += 2;
        let deltaCycles = 1;
        if (opcode >> 6 === 261) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          this.registers[Rdn] = this.addUpdateFlags(this.registers[Rm], this.registers[Rdn] + (this.C ? 1 : 0));
        } else if (opcode >> 11 === 21) {
          const imm8 = opcode & 255;
          const Rd = opcode >> 8 & 7;
          this.registers[Rd] = this.SP + (imm8 << 2);
        } else if (opcode >> 7 === 352) {
          const imm32 = (opcode & 127) << 2;
          this.SP += imm32;
        } else if (opcode >> 9 === 14) {
          const imm3 = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.addUpdateFlags(this.registers[Rn], imm3);
        } else if (opcode >> 11 === 6) {
          const imm8 = opcode & 255;
          const Rdn = opcode >> 8 & 7;
          this.registers[Rdn] = this.addUpdateFlags(this.registers[Rdn], imm8);
        } else if (opcode >> 9 === 12) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.addUpdateFlags(this.registers[Rn], this.registers[Rm]);
        } else if (opcode >> 8 === 68) {
          const Rm = opcode >> 3 & 15;
          const Rdn = (opcode & 128) >> 4 | opcode & 7;
          const leftValue = Rdn === pcRegister ? this.PC + 2 : this.registers[Rdn];
          const rightValue = this.registers[Rm];
          const result = leftValue + rightValue;
          if (Rdn !== spRegister && Rdn !== pcRegister) {
            this.registers[Rdn] = result;
          } else if (Rdn === pcRegister) {
            this.registers[Rdn] = result & ~1;
            deltaCycles++;
          } else if (Rdn === spRegister) {
            this.registers[Rdn] = result & ~3;
          }
        } else if (opcode >> 11 === 20) {
          const imm8 = opcode & 255;
          const Rd = opcode >> 8 & 7;
          this.registers[Rd] = (opcodePC & 4294967292) + 4 + (imm8 << 2);
        } else if (opcode >> 6 === 256) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const result = this.registers[Rdn] & this.registers[Rm];
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = (result & 4294967295) === 0;
        } else if (opcode >> 11 === 2) {
          const imm5 = opcode >> 6 & 31;
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          const shiftN = imm5 ? imm5 : 32;
          const result = shiftN < 32 ? input >> shiftN : (input & 2147483648) >> 31;
          this.registers[Rd] = result;
          this.N = !!(result & 2147483648);
          this.Z = (result & 4294967295) === 0;
          this.C = input & 1 << shiftN - 1 ? true : false;
        } else if (opcode >> 6 === 260) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const input = this.registers[Rdn];
          const shiftN = (this.registers[Rm] & 255) < 32 ? this.registers[Rm] & 255 : 32;
          const result = shiftN < 32 ? input >> shiftN : (input & 2147483648) >> 31;
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = (result & 4294967295) === 0;
          this.C = input & 1 << shiftN - 1 ? true : false;
        } else if (opcode >> 12 === 13 && (opcode >> 9 & 7) !== 7) {
          let imm8 = (opcode & 255) << 1;
          const cond = opcode >> 8 & 15;
          if (imm8 & 1 << 8) {
            imm8 = (imm8 & 511) - 512;
          }
          if (this.checkCondition(cond)) {
            this.PC += imm8 + 2;
            deltaCycles++;
          }
        } else if (opcode >> 11 === 28) {
          if (this.readUint16(opcodePC + 2) === 43981 && this.readUint16(opcodePC + 4) === 65535) {
            let profTag = "";
            for (let i = opcodePC + 6; 1; i++) {
              let ch = this.readUint8(i);
              if (ch == 0)
                break;
              profTag = profTag + String.fromCharCode(ch);
            }
            this.rp2040.onTrace(this.coreNumber, this.PC, profTag);
          }
          let imm11 = (opcode & 2047) << 1;
          if (imm11 & 1 << 11) {
            imm11 = (imm11 & 2047) - 2048;
          }
          this.PC += imm11 + 2;
          deltaCycles++;
        } else if (opcode >> 6 === 270) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const result = this.registers[Rdn] &= ~this.registers[Rm];
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
        } else if (opcode >> 8 === 190) {
          const imm8 = opcode & 255;
          this.breakRewind = 2;
          (_a = this.onBreak) === null || _a === void 0 ? void 0 : _a.call(this, imm8);
        } else if (opcode >> 11 === 30 && opcode2 >> 14 === 3 && (opcode2 >> 12 & 1) == 1) {
          const imm11 = opcode2 & 2047;
          const J2 = opcode2 >> 11 & 1;
          const J1 = opcode2 >> 13 & 1;
          const imm10 = opcode & 1023;
          const S = opcode >> 10 & 1;
          const I1 = 1 - (S ^ J1);
          const I2 = 1 - (S ^ J2);
          const imm32 = (S ? 255 : 0) << 24 | (I1 << 23 | I2 << 22 | imm10 << 12 | imm11 << 1);
          this.LR = this.PC + 2 | 1;
          this.PC += 2 + imm32;
          deltaCycles += 2;
          this.blTaken(this, false);
        } else if (opcode >> 7 === 143 && (opcode & 7) === 0) {
          const Rm = opcode >> 3 & 15;
          this.LR = this.PC | 1;
          this.PC = this.registers[Rm] & ~1;
          deltaCycles++;
          this.blTaken(this, true);
        } else if (opcode >> 7 === 142 && (opcode & 7) === 0) {
          const Rm = opcode >> 3 & 15;
          this.BXWritePC(this.registers[Rm]);
          deltaCycles++;
        } else if (opcode >> 6 === 267) {
          const Rm = opcode >> 3 & 7;
          const Rn = opcode & 7;
          this.addUpdateFlags(this.registers[Rn], this.registers[Rm]);
        } else if (opcode >> 11 === 5) {
          const Rn = opcode >> 8 & 7;
          const imm8 = opcode & 255;
          this.substractUpdateFlags(this.registers[Rn], imm8);
        } else if (opcode >> 6 === 266) {
          const Rm = opcode >> 3 & 7;
          const Rn = opcode & 7;
          this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
        } else if (opcode >> 8 === 69) {
          const Rm = opcode >> 3 & 15;
          const Rn = opcode >> 4 & 8 | opcode & 7;
          this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
        } else if (opcode === 46706) {
          this.PM = true;
        } else if (opcode === 46690) {
          this.PM = false;
          this.interruptsUpdated = true;
        } else if (opcode === 62399 && (opcode2 & 65520) === 36688) {
          this.PC += 2;
          deltaCycles += 2;
        } else if (opcode === 62399 && (opcode2 & 65520) === 36672) {
          this.PC += 2;
          deltaCycles += 2;
        } else if (opcode >> 6 === 257) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const result = this.registers[Rm] ^ this.registers[Rdn];
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
        } else if (opcode === 62399 && (opcode2 & 65520) === 36704) {
          this.PC += 2;
          deltaCycles += 2;
        } else if (opcode >> 11 === 25) {
          const Rn = opcode >> 8 & 7;
          const registers = opcode & 255;
          let address = this.registers[Rn];
          for (let i = 0; i < 8; i++) {
            if (registers & 1 << i) {
              this.registers[i] = this.readUint32(address);
              address += 4;
              deltaCycles++;
            }
          }
          if (!(registers & 1 << Rn)) {
            this.registers[Rn] = address;
          }
        } else if (opcode >> 11 === 13) {
          const imm5 = (opcode >> 6 & 31) << 2;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rn] + imm5;
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint32(addr);
        } else if (opcode >> 11 === 19) {
          const Rt = opcode >> 8 & 7;
          const imm8 = opcode & 255;
          const addr = this.SP + (imm8 << 2);
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint32(addr);
        } else if (opcode >> 11 === 9) {
          const imm8 = (opcode & 255) << 2;
          const Rt = opcode >> 8 & 7;
          const nextPC = this.PC + 2;
          const addr = (nextPC & 4294967292) + imm8;
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint32(addr);
        } else if (opcode >> 9 === 44) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint32(addr);
        } else if (opcode >> 11 === 15) {
          const imm5 = opcode >> 6 & 31;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rn] + imm5;
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint8(addr);
        } else if (opcode >> 9 === 46) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint8(addr);
        } else if (opcode >> 11 === 17) {
          const imm5 = opcode >> 6 & 31;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rn] + (imm5 << 1);
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint16(addr);
        } else if (opcode >> 9 === 45) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = this.readUint16(addr);
        } else if (opcode >> 9 === 43) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = signExtend8(this.readUint8(addr));
        } else if (opcode >> 9 === 47) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const addr = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(addr);
          this.registers[Rt] = signExtend16(this.readUint16(addr));
        } else if (opcode >> 11 === 0) {
          const imm5 = opcode >> 6 & 31;
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          const result = input << imm5;
          this.registers[Rd] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
          this.C = imm5 ? !!(input & 1 << 32 - imm5) : this.C;
        } else if (opcode >> 6 === 258) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const input = this.registers[Rdn];
          const shiftCount = this.registers[Rm] & 255;
          const result = shiftCount >= 32 ? 0 : input << shiftCount;
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
          this.C = shiftCount ? !!(input & 1 << 32 - shiftCount) : this.C;
        } else if (opcode >> 11 === 1) {
          const imm5 = opcode >> 6 & 31;
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          const result = imm5 ? input >>> imm5 : 0;
          this.registers[Rd] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
          this.C = !!(input >>> (imm5 ? imm5 - 1 : 31) & 1);
        } else if (opcode >> 6 === 259) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const shiftAmount = this.registers[Rm] & 255;
          const input = this.registers[Rdn];
          const result = shiftAmount < 32 ? input >>> shiftAmount : 0;
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
          this.C = shiftAmount <= 32 ? !!(input >>> shiftAmount - 1 & 1) : false;
        } else if (opcode >> 8 === 70) {
          const Rm = opcode >> 3 & 15;
          const Rd = opcode >> 4 & 8 | opcode & 7;
          let value = Rm === pcRegister ? this.PC + 2 : this.registers[Rm];
          if (Rd === pcRegister) {
            deltaCycles++;
            value &= ~1;
          } else if (Rd === spRegister) {
            value &= ~3;
          }
          this.registers[Rd] = value;
        } else if (opcode >> 11 === 4) {
          const value = opcode & 255;
          const Rd = opcode >> 8 & 7;
          this.registers[Rd] = value;
          this.N = !!(value & 2147483648);
          this.Z = value === 0;
        } else if (opcode === 62447 && opcode2 >> 12 == 8) {
          const SYSm = opcode2 & 255;
          const Rd = opcode2 >> 8 & 15;
          this.registers[Rd] = this.readSpecialRegister(SYSm);
          this.PC += 2;
          deltaCycles += 2;
        } else if (opcode >> 4 === 3896 && opcode2 >> 8 == 136) {
          const SYSm = opcode2 & 255;
          const Rn = opcode & 15;
          this.writeSpecialRegister(SYSm, this.registers[Rn]);
          this.PC += 2;
          deltaCycles += 2;
        } else if (opcode >> 6 === 269) {
          const Rn = opcode >> 3 & 7;
          const Rdm = opcode & 7;
          const result = Math.imul(this.registers[Rn], this.registers[Rdm]);
          this.registers[Rdm] = result;
          this.N = !!(result & 2147483648);
          this.Z = (result & 4294967295) === 0;
        } else if (opcode >> 6 === 271) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const result = ~this.registers[Rm];
          this.registers[Rd] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
        } else if (opcode >> 6 === 268) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const result = this.registers[Rdn] | this.registers[Rm];
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = (result & 4294967295) === 0;
        } else if (opcode >> 9 === 94) {
          const P = opcode >> 8 & 1;
          let address = this.SP;
          for (let i = 0; i <= 7; i++) {
            if (opcode & 1 << i) {
              this.registers[i] = this.readUint32(address);
              address += 4;
              deltaCycles++;
            }
          }
          if (P) {
            this.SP = address + 4;
            this.BXWritePC(this.readUint32(address));
            deltaCycles += 2;
          } else {
            this.SP = address;
          }
        } else if (opcode >> 9 === 90) {
          let bitCount = 0;
          for (let i = 0; i <= 8; i++) {
            if (opcode & 1 << i) {
              bitCount++;
            }
          }
          let address = this.SP - 4 * bitCount;
          for (let i = 0; i <= 7; i++) {
            if (opcode & 1 << i) {
              this.writeUint32(address, this.registers[i]);
              deltaCycles++;
              address += 4;
            }
          }
          if (opcode & 1 << 8) {
            this.writeUint32(address, this.registers[14]);
          }
          this.SP -= 4 * bitCount;
        } else if (opcode >> 6 === 744) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          this.registers[Rd] = (input & 255) << 24 | (input >> 8 & 255) << 16 | (input >> 16 & 255) << 8 | input >> 24 & 255;
        } else if (opcode >> 6 === 745) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          this.registers[Rd] = (input >> 16 & 255) << 24 | (input >> 24 & 255) << 16 | (input & 255) << 8 | input >> 8 & 255;
        } else if (opcode >> 6 === 747) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          const input = this.registers[Rm];
          this.registers[Rd] = signExtend16((input & 255) << 8 | input >> 8 & 255);
        } else if (opcode >> 6 === 263) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          const input = this.registers[Rdn];
          const shift = (this.registers[Rm] & 255) % 32;
          const result = input >>> shift | input << 32 - shift;
          this.registers[Rdn] = result;
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
          this.C = !!(result & 2147483648);
        } else if (opcode >> 6 === 265) {
          const Rn = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.substractUpdateFlags(0, this.registers[Rn]);
        } else if (opcode === 48896) {
        } else if (opcode >> 6 === 262) {
          const Rm = opcode >> 3 & 7;
          const Rdn = opcode & 7;
          this.registers[Rdn] = this.substractUpdateFlags(this.registers[Rdn], this.registers[Rm] + (1 - (this.C ? 1 : 0)));
        } else if (opcode === 48960) {
          this.fireSEV();
        } else if (opcode >> 11 === 24) {
          const Rn = opcode >> 8 & 7;
          const registers = opcode & 255;
          let address = this.registers[Rn];
          for (let i = 0; i < 8; i++) {
            if (registers & 1 << i) {
              this.writeUint32(address, this.registers[i]);
              address += 4;
              deltaCycles++;
            }
          }
          if (!(registers & 1 << Rn)) {
            this.registers[Rn] = address;
          }
        } else if (opcode >> 11 === 12) {
          const imm5 = (opcode >> 6 & 31) << 2;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rn] + imm5;
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint32(address, this.registers[Rt]);
        } else if (opcode >> 11 === 18) {
          const Rt = opcode >> 8 & 7;
          const imm8 = opcode & 255;
          const address = this.SP + (imm8 << 2);
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint32(address, this.registers[Rt]);
        } else if (opcode >> 9 === 40) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint32(address, this.registers[Rt]);
        } else if (opcode >> 11 === 14) {
          const imm5 = opcode >> 6 & 31;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rn] + imm5;
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint8(address, this.registers[Rt]);
        } else if (opcode >> 9 === 42) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint8(address, this.registers[Rt]);
        } else if (opcode >> 11 === 16) {
          const imm5 = (opcode >> 6 & 31) << 1;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rn] + imm5;
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint16(address, this.registers[Rt]);
        } else if (opcode >> 9 === 41) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rt = opcode & 7;
          const address = this.registers[Rm] + this.registers[Rn];
          deltaCycles += this.cyclesIO(address, true);
          this.writeUint16(address, this.registers[Rt]);
        } else if (opcode >> 7 === 353) {
          const imm32 = (opcode & 127) << 2;
          this.SP -= imm32;
        } else if (opcode >> 9 === 15) {
          const imm3 = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.substractUpdateFlags(this.registers[Rn], imm3);
        } else if (opcode >> 11 === 7) {
          const imm8 = opcode & 255;
          const Rdn = opcode >> 8 & 7;
          this.registers[Rdn] = this.substractUpdateFlags(this.registers[Rdn], imm8);
        } else if (opcode >> 9 === 13) {
          const Rm = opcode >> 6 & 7;
          const Rn = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.substractUpdateFlags(this.registers[Rn], this.registers[Rm]);
        } else if (opcode >> 8 === 223) {
          this.pendingSVCall = true;
          this.interruptsUpdated = true;
        } else if (opcode >> 6 === 713) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = signExtend8(this.registers[Rm]);
        } else if (opcode >> 6 === 712) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = signExtend16(this.registers[Rm]);
        } else if (opcode >> 6 == 264) {
          const Rm = opcode >> 3 & 7;
          const Rn = opcode & 7;
          const result = this.registers[Rn] & this.registers[Rm];
          this.N = !!(result & 2147483648);
          this.Z = result === 0;
        } else if (opcode >> 8 == 222) {
          const imm8 = opcode & 255;
          this.breakRewind = 2;
          (_b = this.onBreak) === null || _b === void 0 ? void 0 : _b.call(this, imm8);
        } else if (opcode >> 4 === 3967 && opcode2 >> 12 === 10) {
          const imm4 = opcode & 15;
          const imm12 = opcode2 & 4095;
          this.breakRewind = 4;
          (_c = this.onBreak) === null || _c === void 0 ? void 0 : _c.call(this, imm4 << 12 | imm12);
          this.PC += 2;
        } else if (opcode >> 6 == 715) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.registers[Rm] & 255;
        } else if (opcode >> 6 == 714) {
          const Rm = opcode >> 3 & 7;
          const Rd = opcode & 7;
          this.registers[Rd] = this.registers[Rm] & 65535;
        } else if (opcode === 48928) {
          deltaCycles++;
          if (this.eventRegistered) {
            this.eventRegistered = false;
          } else {
            this.waiting = true;
          }
        } else if (opcode === 48944) {
          deltaCycles++;
          this.waiting = true;
        } else if (opcode === 48912) {
          this.logger.info(this.coreLabel, "Yield");
        } else {
          this.logger.warn(this.coreLabel, `Warning: Instruction at ${opcodePC.toString(16)} is not implemented yet!`);
          this.logger.warn(this.coreLabel, `Opcode: 0x${opcode.toString(16)} (0x${opcode2.toString(16)})`);
        }
        this.cycles += deltaCycles;
        return deltaCycles;
      }
    };
    exports2.CortexM0Core = CortexM0Core;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/adc.js
var require_adc = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/adc.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPADC = void 0;
    var fifo_1 = require_fifo();
    var peripheral_12 = require_peripheral();
    var CS = 0;
    var RESULT = 4;
    var FCS = 8;
    var FIFO_REG = 12;
    var DIV = 16;
    var INTR = 20;
    var INTE = 24;
    var INTF = 28;
    var INTS = 32;
    var CS_RROBIN_MASK = 31;
    var CS_RROBIN_SHIFT = 16;
    var CS_AINSEL_MASK = 7;
    var CS_AINSEL_SHIFT = 12;
    var CS_ERR_STICKY = 1 << 10;
    var CS_ERR = 1 << 9;
    var CS_READY = 1 << 8;
    var CS_START_MANY = 1 << 3;
    var CS_START_ONE = 1 << 2;
    var CS_TS_EN = 1 << 1;
    var CS_EN = 1 << 0;
    var CS_WRITE_MASK = CS_RROBIN_MASK << CS_RROBIN_SHIFT | CS_AINSEL_MASK << CS_AINSEL_SHIFT | CS_START_MANY | CS_START_ONE | CS_TS_EN | CS_EN;
    var FCS_THRES_MASK = 15;
    var FCS_THRESH_SHIFT = 24;
    var FCS_LEVEL_MASK = 15;
    var FCS_LEVEL_SHIFT = 16;
    var FCS_OVER = 1 << 11;
    var FCS_UNDER = 1 << 10;
    var FCS_FULL = 1 << 9;
    var FCS_EMPTY = 1 << 8;
    var FCS_DREQ_EN = 1 << 3;
    var FCS_ERR = 1 << 2;
    var FCS_SHIFT = 1 << 1;
    var FCS_EN = 1 << 0;
    var FCS_WRITE_MASK = FCS_THRES_MASK << FCS_THRESH_SHIFT | FCS_DREQ_EN | FCS_ERR | FCS_SHIFT | FCS_EN;
    var FIFO_ERR = 1 << 15;
    var DIV_INT_MASK = 65535;
    var DIV_INT_SHIFT = 8;
    var DIV_FRAC_MASK = 255;
    var DIV_FRAC_SHIFT = 0;
    var FIFO_INT = 1 << 0;
    var RPADC = class extends peripheral_12.BasePeripheral {
      get temperatueEnable() {
        return this.cs & CS_TS_EN;
      }
      get enabled() {
        return this.cs & CS_EN;
      }
      get divider() {
        return 1 + (this.clockDiv >> DIV_INT_SHIFT & DIV_INT_MASK) + (this.clockDiv >> DIV_FRAC_SHIFT & DIV_FRAC_MASK) / 256;
      }
      get intRaw() {
        const thres = this.fcs >> FCS_THRESH_SHIFT & FCS_THRES_MASK;
        return this.fifo.itemCount >= thres ? FIFO_INT : 0;
      }
      get intStatus() {
        return this.intRaw & this.intEnable | this.intForce;
      }
      get activeChannel() {
        return this.cs >> CS_AINSEL_SHIFT & CS_AINSEL_MASK;
      }
      set activeChannel(channel) {
        this.cs &= ~(CS_AINSEL_MASK << CS_AINSEL_SHIFT);
        this.cs |= (channel & CS_AINSEL_SHIFT) << CS_AINSEL_SHIFT;
      }
      constructor(rp2040, name, adc_interrupt, adc_dreq) {
        super(rp2040, name);
        this.adc_interrupt = adc_interrupt;
        this.adc_dreq = adc_dreq;
        this.numChannels = 5;
        this.resolution = 12;
        this.sampleTime = 2;
        this.channelValues = [0, 0, 0, 0, 0];
        this.onADCRead = (channel) => {
          this.currentChannel = channel;
          this.sampleAlarm.schedule(this.sampleTime * 1e3);
        };
        this.fifo = new fifo_1.FIFO(4);
        this.cs = 0;
        this.fcs = 0;
        this.clockDiv = 0;
        this.intEnable = 0;
        this.intForce = 0;
        this.result = 0;
        this.busy = false;
        this.err = false;
        this.currentChannel = 0;
        this.sampleAlarm = this.rp2040.clock.createAlarm(() => this.completeADCRead(this.channelValues[this.currentChannel], false));
        this.multiShotAlarm = this.rp2040.clock.createAlarm(() => {
          if (this.cs & CS_START_MANY) {
            this.startADCRead();
          }
        });
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.adc_interrupt, !!this.intStatus);
      }
      startADCRead() {
        this.busy = true;
        this.onADCRead(this.activeChannel);
      }
      updateDMA() {
        if (this.fcs & FCS_DREQ_EN) {
          const thres = this.fcs >> FCS_THRESH_SHIFT & FCS_THRES_MASK;
          if (this.fifo.itemCount >= thres) {
            this.rp2040.dma_setDREQ(this.adc_dreq);
          } else {
            this.rp2040.dma_clearDREQ(this.adc_dreq);
          }
        }
      }
      completeADCRead(value, error) {
        this.busy = false;
        this.result = value;
        if (error) {
          this.cs |= CS_ERR_STICKY | CS_ERR;
        } else {
          this.cs &= ~CS_ERR;
        }
        if (this.fcs & FCS_EN) {
          if (this.fifo.full) {
            this.fcs |= FCS_OVER;
          } else {
            value &= 4095;
            if (this.fcs & FCS_SHIFT) {
              value >>= 4;
            }
            if (error && this.fcs & FCS_ERR) {
              value |= FIFO_ERR;
            }
            this.fifo.push(value);
            this.updateDMA();
            this.checkInterrupts();
          }
        }
        const round = this.cs >> CS_RROBIN_SHIFT & CS_RROBIN_MASK;
        if (round) {
          let channel = this.activeChannel + 1;
          while (!(round & 1 << channel)) {
            channel = (channel + 1) % this.numChannels;
          }
          this.activeChannel = channel;
        }
        if (this.cs & CS_START_MANY) {
          const clockMHZ = 48;
          const sampleTicks = clockMHZ * this.sampleTime;
          if (this.divider > sampleTicks) {
            const micros = (this.divider - sampleTicks) / clockMHZ;
            this.multiShotAlarm.schedule(micros * 1e3);
          } else {
            this.startADCRead();
          }
        }
      }
      readUint32(offset) {
        switch (offset) {
          case CS:
            return this.cs | (this.err ? CS_ERR : 0) | (this.busy ? 0 : CS_READY);
          case RESULT:
            return this.result;
          case FCS:
            return this.fcs | (this.fifo.itemCount & FCS_LEVEL_MASK) << FCS_LEVEL_SHIFT | (this.fifo.full ? FCS_FULL : 0) | (this.fifo.empty ? FCS_EMPTY : 0);
          case FIFO_REG:
            if (this.fifo.empty) {
              this.fcs |= FCS_UNDER;
              return 0;
            } else {
              const value = this.fifo.pull();
              this.updateDMA();
              return value;
            }
          case DIV:
            return this.clockDiv;
          case INTR:
            return this.intRaw;
          case INTE:
            return this.intEnable;
          case INTF:
            return this.intForce;
          case INTS:
            return this.intStatus;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case CS:
            this.fcs &= ~(value & CS_ERR_STICKY);
            this.cs = this.cs & ~CS_WRITE_MASK | value & CS_WRITE_MASK;
            if (value & CS_EN && !this.busy && (value & CS_START_ONE || value & CS_START_MANY)) {
              this.startADCRead();
            }
            break;
          case FCS:
            this.fcs &= ~(value & (FCS_OVER | FCS_UNDER));
            this.fcs = this.fcs & ~FCS_WRITE_MASK | value & FCS_WRITE_MASK;
            this.checkInterrupts();
            break;
          case DIV:
            this.clockDiv = value;
            break;
          case INTE:
            this.intEnable = value & FIFO_INT;
            this.checkInterrupts();
            break;
          case INTF:
            this.intForce = value & FIFO_INT;
            this.checkInterrupts();
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPADC = RPADC;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/busctrl.js
var require_busctrl = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/busctrl.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPBUSCTRL = void 0;
    var peripheral_12 = require_peripheral();
    var BUS_PRIORITY_ACK = 4;
    var PERFCTR0 = 8;
    var PERFSEL0 = 12;
    var PERFCTR1 = 16;
    var PERFSEL1 = 20;
    var PERFCTR2 = 24;
    var PERFSEL2 = 28;
    var PERFCTR3 = 32;
    var PERFSEL3 = 36;
    var RPBUSCTRL = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
        this.voltageSelect = 0;
        this.perfCtr = [0, 0, 0, 0];
        this.perfSel = [31, 31, 31, 31];
      }
      readUint32(offset) {
        switch (offset) {
          case BUS_PRIORITY_ACK:
            return 1;
          case PERFCTR0:
            return this.perfCtr[0];
          case PERFSEL0:
            return this.perfSel[0];
          case PERFCTR1:
            return this.perfCtr[1];
          case PERFSEL1:
            return this.perfSel[1];
          case PERFCTR2:
            return this.perfCtr[2];
          case PERFSEL2:
            return this.perfSel[2];
          case PERFCTR3:
            return this.perfCtr[3];
          case PERFSEL3:
            return this.perfSel[3];
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case PERFCTR0:
            this.perfCtr[0] = 0;
            break;
          case PERFSEL0:
            this.perfSel[0] = value & 31;
            break;
          case PERFCTR1:
            this.perfCtr[1] = 0;
            break;
          case PERFSEL1:
            this.perfSel[1] = value & 31;
            break;
          case PERFCTR2:
            this.perfCtr[2] = 0;
            break;
          case PERFSEL2:
            this.perfSel[2] = value & 31;
            break;
          case PERFCTR3:
            this.perfCtr[3] = 0;
            break;
          case PERFSEL3:
            this.perfSel[3] = value & 31;
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPBUSCTRL = RPBUSCTRL;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/clocks.js
var require_clocks = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/clocks.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPClocks = void 0;
    var peripheral_12 = require_peripheral();
    var CLK_REF_CTRL = 48;
    var CLK_REF_SELECTED = 56;
    var CLK_SYS_CTRL = 60;
    var CLK_SYS_SELECTED = 68;
    var RPClocks = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
        this.refCtrl = 0;
        this.sysCtrl = 0;
        this.clk_fc0_status = 0;
        switch (rp2040.identifier) {
          case "rp2040":
            this.clk_fc0_status = 152;
            break;
          case "rp2350":
            this.clk_fc0_status = 164;
            break;
          default:
            throw new Error("Unknown chip id");
        }
      }
      readUint32(offset) {
        switch (offset) {
          case CLK_REF_CTRL:
            return this.refCtrl;
          case CLK_REF_SELECTED:
            return 1 << (this.refCtrl & 3);
          case CLK_SYS_CTRL:
            return this.sysCtrl;
          case CLK_SYS_SELECTED:
            return 1 << (this.sysCtrl & 1);
          case this.clk_fc0_status:
            return 17;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case CLK_REF_CTRL:
            this.refCtrl = value;
            break;
          case CLK_SYS_CTRL:
            this.sysCtrl = value;
            break;
          default:
            super.writeUint32(offset, value);
            break;
        }
      }
    };
    exports2.RPClocks = RPClocks;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/dma.js
var require_dma = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/dma.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPDMA = exports2.RPDMAChannel = exports2.DREQChannel = void 0;
    var peripheral_12 = require_peripheral();
    var DREQChannel;
    (function(DREQChannel2) {
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX0"] = 0] = "DREQ_PIO0_TX0";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX1"] = 1] = "DREQ_PIO0_TX1";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX2"] = 2] = "DREQ_PIO0_TX2";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX3"] = 3] = "DREQ_PIO0_TX3";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX0"] = 4] = "DREQ_PIO0_RX0";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX1"] = 5] = "DREQ_PIO0_RX1";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX2"] = 6] = "DREQ_PIO0_RX2";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX3"] = 7] = "DREQ_PIO0_RX3";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX0"] = 8] = "DREQ_PIO1_TX0";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX1"] = 9] = "DREQ_PIO1_TX1";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX2"] = 10] = "DREQ_PIO1_TX2";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX3"] = 11] = "DREQ_PIO1_TX3";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX0"] = 12] = "DREQ_PIO1_RX0";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX1"] = 13] = "DREQ_PIO1_RX1";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX2"] = 14] = "DREQ_PIO1_RX2";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX3"] = 15] = "DREQ_PIO1_RX3";
      DREQChannel2[DREQChannel2["DREQ_SPI0_TX"] = 16] = "DREQ_SPI0_TX";
      DREQChannel2[DREQChannel2["DREQ_SPI0_RX"] = 17] = "DREQ_SPI0_RX";
      DREQChannel2[DREQChannel2["DREQ_SPI1_TX"] = 18] = "DREQ_SPI1_TX";
      DREQChannel2[DREQChannel2["DREQ_SPI1_RX"] = 19] = "DREQ_SPI1_RX";
      DREQChannel2[DREQChannel2["DREQ_UART0_TX"] = 20] = "DREQ_UART0_TX";
      DREQChannel2[DREQChannel2["DREQ_UART0_RX"] = 21] = "DREQ_UART0_RX";
      DREQChannel2[DREQChannel2["DREQ_UART1_TX"] = 22] = "DREQ_UART1_TX";
      DREQChannel2[DREQChannel2["DREQ_UART1_RX"] = 23] = "DREQ_UART1_RX";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP0"] = 24] = "DREQ_PWM_WRAP0";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP1"] = 25] = "DREQ_PWM_WRAP1";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP2"] = 26] = "DREQ_PWM_WRAP2";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP3"] = 27] = "DREQ_PWM_WRAP3";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP4"] = 28] = "DREQ_PWM_WRAP4";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP5"] = 29] = "DREQ_PWM_WRAP5";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP6"] = 30] = "DREQ_PWM_WRAP6";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP7"] = 31] = "DREQ_PWM_WRAP7";
      DREQChannel2[DREQChannel2["DREQ_I2C0_TX"] = 32] = "DREQ_I2C0_TX";
      DREQChannel2[DREQChannel2["DREQ_I2C0_RX"] = 33] = "DREQ_I2C0_RX";
      DREQChannel2[DREQChannel2["DREQ_I2C1_TX"] = 34] = "DREQ_I2C1_TX";
      DREQChannel2[DREQChannel2["DREQ_I2C1_RX"] = 35] = "DREQ_I2C1_RX";
      DREQChannel2[DREQChannel2["DREQ_ADC"] = 36] = "DREQ_ADC";
      DREQChannel2[DREQChannel2["DREQ_XIP_STREAM"] = 37] = "DREQ_XIP_STREAM";
      DREQChannel2[DREQChannel2["DREQ_XIP_SSITX"] = 38] = "DREQ_XIP_SSITX";
      DREQChannel2[DREQChannel2["DREQ_XIP_SSIRX"] = 39] = "DREQ_XIP_SSIRX";
      DREQChannel2[DREQChannel2["DREQ_MAX"] = 40] = "DREQ_MAX";
    })(DREQChannel || (exports2.DREQChannel = DREQChannel = {}));
    var TREQ;
    (function(TREQ2) {
      TREQ2[TREQ2["Timer0"] = 59] = "Timer0";
      TREQ2[TREQ2["Timer1"] = 60] = "Timer1";
      TREQ2[TREQ2["Timer2"] = 61] = "Timer2";
      TREQ2[TREQ2["Timer3"] = 62] = "Timer3";
      TREQ2[TREQ2["Permanent"] = 63] = "Permanent";
    })(TREQ || (TREQ = {}));
    var CHn_READ_ADDR = 0;
    var CHn_WRITE_ADDR = 4;
    var CHn_TRANS_COUNT = 8;
    var CHn_CTRL_TRIG = 12;
    var CHn_AL1_CTRL = 16;
    var CHn_AL1_READ_ADDR = 20;
    var CHn_AL1_WRITE_ADDR = 24;
    var CHn_AL1_TRANS_COUNT_TRIG = 28;
    var CHn_AL2_CTRL = 32;
    var CHn_AL2_TRANS_COUNT = 36;
    var CHn_AL2_READ_ADDR = 40;
    var CHn_AL2_WRITE_ADDR_TRIG = 44;
    var CHn_AL3_CTRL = 48;
    var CHn_AL3_WRITE_ADDR = 52;
    var CHn_AL3_TRANS_COUNT = 56;
    var CHn_AL3_READ_ADDR_TRIG = 60;
    var CHn_DBG_CTDREQ = 2048;
    var CHn_DBG_TCR = 2052;
    var CHANNEL_REGISTERS_SIZE = 12 * 64;
    var CHANNEL_REGISTERS_MASK = 2111;
    var INTR = 1024;
    var INTE0 = 1028;
    var INTF0 = 1032;
    var INTS0 = 1036;
    var INTE1 = 1044;
    var INTF1 = 1048;
    var INTS1 = 1052;
    var TIMER0 = 1056;
    var TIMER1 = 1060;
    var TIMER2 = 1064;
    var TIMER3 = 1068;
    var MULTI_CHAN_TRIGGER = 1072;
    var CHAN_ABORT = 1092;
    var N_CHANNELS = 1096;
    var AHB_ERROR = 1 << 31;
    var READ_ERROR = 1 << 30;
    var WRITE_ERROR = 1 << 29;
    var BUSY = 1 << 24;
    var SNIFF_EN = 1 << 23;
    var BSWAP = 1 << 22;
    var IRQ_QUIET = 1 << 21;
    var TREQ_SEL_MASK = 63;
    var TREQ_SEL_SHIFT = 15;
    var CHAIN_TO_MASK = 15;
    var CHAIN_TO_SHIFT = 11;
    var RING_SEL = 1 << 10;
    var RING_SIZE_MASK = 15;
    var RING_SIZE_SHIFT = 6;
    var INCR_WRITE = 1 << 5;
    var INCR_READ = 1 << 4;
    var DATA_SIZE_MASK = 3;
    var DATA_SIZE_SHIFT = 2;
    var HIGH_PRIORITY = 1 << 1;
    var EN = 1 << 0;
    var CHn_CTRL_TRIG_WRITE_MASK = 16777215;
    var CHn_CTRL_TRIG_WC_MASK = READ_ERROR | WRITE_ERROR;
    var RPDMAChannel = class {
      constructor(dma, rp2040, index) {
        this.dma = dma;
        this.rp2040 = rp2040;
        this.index = index;
        this.ctrl = 0;
        this.readAddr = 0;
        this.writeAddr = 0;
        this.transCount = 0;
        this.dreqCounter = 0;
        this.transCountReload = 0;
        this.treqValue = 0;
        this.dataSize = 1;
        this.chainTo = 0;
        this.ringMask = 0;
        this.transferFn = () => 0;
        this.transfer8 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint8(this.writeAddr, rp20402.readUint8(this.readAddr));
        };
        this.transfer16 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint16(this.writeAddr, rp20402.readUint16(this.readAddr));
        };
        this.transferSwap16 = () => {
          const { rp2040: rp20402 } = this;
          const input = rp20402.readUint16(this.readAddr);
          rp20402.writeUint16(this.writeAddr, (input & 255) << 8 | input >> 8);
        };
        this.transfer32 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint32(this.writeAddr, rp20402.readUint32(this.readAddr));
        };
        this.transferSwap32 = () => {
          const { rp2040: rp20402 } = this;
          const input = rp20402.readUint32(this.readAddr);
          rp20402.writeUint32(this.writeAddr, (input & 255) << 24 | (input & 65280) << 8 | (input & 16711680) >> 8 | input >> 24 & 255);
        };
        this.transfer = () => {
          var _a;
          const { ctrl, dataSize, ringMask } = this;
          this.transferFn();
          if (ctrl & INCR_READ) {
            if (ringMask && !(ctrl & RING_SEL)) {
              this.readAddr = this.readAddr & ~ringMask | this.readAddr + dataSize & ringMask;
            } else {
              this.readAddr += dataSize;
            }
          }
          if (ctrl & INCR_WRITE) {
            if (ringMask && ctrl & RING_SEL) {
              this.writeAddr = this.writeAddr & ~ringMask | this.writeAddr + dataSize & ringMask;
            } else {
              this.writeAddr += dataSize;
            }
          }
          this.transCount--;
          if (this.transCount > 0) {
            this.scheduleTransfer();
          } else {
            this.ctrl &= ~BUSY;
            if (!(this.ctrl & IRQ_QUIET)) {
              this.dma.intRaw |= 1 << this.index;
              this.dma.checkInterrupts();
            }
            if (this.chainTo !== this.index) {
              (_a = this.dma.channels[this.chainTo]) === null || _a === void 0 ? void 0 : _a.start();
            }
          }
        };
        this.transferAlarm = rp2040.clock.createAlarm(this.transfer);
        this.reset();
      }
      start() {
        if (!(this.ctrl & EN) || this.ctrl & BUSY) {
          return;
        }
        this.ctrl |= BUSY;
        this.transCount = this.transCountReload;
        if (this.transCount) {
          this.scheduleTransfer();
        }
      }
      get treq() {
        return this.treqValue;
      }
      get active() {
        return this.ctrl & EN && this.ctrl & BUSY;
      }
      scheduleTransfer() {
        if (this.dma.dreq[this.treqValue] || this.treqValue === TREQ.Permanent) {
          this.transferAlarm.schedule(0);
        } else {
          const delay = this.dma.getTimer(this.treqValue);
          if (delay) {
            this.transferAlarm.schedule(delay * 1e3);
          }
        }
      }
      abort() {
        this.ctrl &= ~BUSY;
        this.transferAlarm.cancel();
      }
      readUint32(offset) {
        switch (offset) {
          case CHn_READ_ADDR:
          case CHn_AL1_READ_ADDR:
          case CHn_AL2_READ_ADDR:
          case CHn_AL3_READ_ADDR_TRIG:
            return this.readAddr;
          case CHn_WRITE_ADDR:
          case CHn_AL1_WRITE_ADDR:
          case CHn_AL2_WRITE_ADDR_TRIG:
          case CHn_AL3_WRITE_ADDR:
            return this.writeAddr;
          case CHn_TRANS_COUNT:
          case CHn_AL1_TRANS_COUNT_TRIG:
          case CHn_AL2_TRANS_COUNT:
          case CHn_AL3_TRANS_COUNT:
            return this.transCount;
          case CHn_CTRL_TRIG:
          case CHn_AL1_CTRL:
          case CHn_AL2_CTRL:
          case CHn_AL3_CTRL:
            return this.ctrl;
          case CHn_DBG_CTDREQ:
            return this.dreqCounter;
          case CHn_DBG_TCR:
            return this.transCountReload;
        }
        return 0;
      }
      writeUint32(offset, value) {
        switch (offset) {
          case CHn_READ_ADDR:
          case CHn_AL1_READ_ADDR:
          case CHn_AL2_READ_ADDR:
          case CHn_AL3_READ_ADDR_TRIG:
            this.readAddr = value;
            break;
          case CHn_WRITE_ADDR:
          case CHn_AL1_WRITE_ADDR:
          case CHn_AL2_WRITE_ADDR_TRIG:
          case CHn_AL3_WRITE_ADDR:
            this.writeAddr = value;
            break;
          case CHn_TRANS_COUNT:
          case CHn_AL1_TRANS_COUNT_TRIG:
          case CHn_AL2_TRANS_COUNT:
          case CHn_AL3_TRANS_COUNT:
            this.transCountReload = value;
            break;
          case CHn_CTRL_TRIG:
          case CHn_AL1_CTRL:
          case CHn_AL2_CTRL:
          case CHn_AL3_CTRL: {
            this.ctrl = this.ctrl & ~CHn_CTRL_TRIG_WRITE_MASK | value & CHn_CTRL_TRIG_WRITE_MASK;
            this.ctrl &= ~(value & CHn_CTRL_TRIG_WC_MASK);
            this.treqValue = this.ctrl >> TREQ_SEL_SHIFT & TREQ_SEL_MASK;
            this.chainTo = this.ctrl >> CHAIN_TO_SHIFT & CHAIN_TO_MASK;
            const ringSize = this.ctrl >> RING_SIZE_SHIFT & RING_SIZE_MASK;
            this.ringMask = ringSize ? (1 << ringSize) - 1 : 0;
            switch (this.ctrl >> DATA_SIZE_SHIFT & DATA_SIZE_MASK) {
              case 1:
                this.dataSize = 2;
                this.transferFn = this.ctrl & BSWAP ? this.transferSwap16 : this.transfer16;
                break;
              case 2:
                this.dataSize = 4;
                this.transferFn = this.ctrl & BSWAP ? this.transferSwap32 : this.transfer32;
                break;
              case 0:
              default:
                this.transferFn = this.transfer8;
                this.dataSize = 1;
            }
            if (this.ctrl & EN && this.ctrl & BUSY) {
              this.scheduleTransfer();
            }
            if (!(this.ctrl & EN)) {
              this.transferAlarm.cancel();
            }
            break;
          }
          case CHn_DBG_CTDREQ:
            this.dreqCounter = 0;
            break;
        }
        if (offset === CHn_AL3_READ_ADDR_TRIG || offset === CHn_AL2_WRITE_ADDR_TRIG || offset === CHn_AL1_TRANS_COUNT_TRIG || offset === CHn_CTRL_TRIG) {
          if (value) {
            this.start();
          } else if (this.ctrl & IRQ_QUIET) {
            this.dma.intRaw |= 1 << this.index;
            this.dma.checkInterrupts();
          }
        }
      }
      reset() {
        this.writeUint32(CHn_CTRL_TRIG, this.index << CHAIN_TO_SHIFT);
      }
    };
    exports2.RPDMAChannel = RPDMAChannel;
    var RPDMA = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, dma_irq_base) {
        super(rp2040, name);
        this.rp2040 = rp2040;
        this.dma_irq_base = dma_irq_base;
        this.channels = [
          new RPDMAChannel(this, this.rp2040, 0),
          new RPDMAChannel(this, this.rp2040, 1),
          new RPDMAChannel(this, this.rp2040, 2),
          new RPDMAChannel(this, this.rp2040, 3),
          new RPDMAChannel(this, this.rp2040, 4),
          new RPDMAChannel(this, this.rp2040, 5),
          new RPDMAChannel(this, this.rp2040, 6),
          new RPDMAChannel(this, this.rp2040, 7),
          new RPDMAChannel(this, this.rp2040, 8),
          new RPDMAChannel(this, this.rp2040, 9),
          new RPDMAChannel(this, this.rp2040, 10),
          new RPDMAChannel(this, this.rp2040, 11)
        ];
        this.intRaw = 0;
        this.intEnable0 = 0;
        this.intForce0 = 0;
        this.intEnable1 = 0;
        this.intForce1 = 0;
        this.timer0 = 0;
        this.timer1 = 0;
        this.timer2 = 0;
        this.timer3 = 0;
        this.dreq = Array(DREQChannel.DREQ_MAX);
      }
      get intStatus0() {
        return this.intRaw & this.intEnable0 | this.intForce0;
      }
      get intStatus1() {
        return this.intRaw & this.intEnable1 | this.intForce1;
      }
      readUint32(offset) {
        if ((offset & 2047) <= CHANNEL_REGISTERS_SIZE) {
          const channelIndex = (offset & 2047) >> 6;
          return this.channels[channelIndex].readUint32(offset & CHANNEL_REGISTERS_MASK);
        }
        switch (offset) {
          case TIMER0:
            return this.timer0;
          case TIMER1:
            return this.timer1;
          case TIMER2:
            return this.timer2;
          case TIMER3:
            return this.timer3;
          case INTR:
            return this.intRaw;
          case INTE0:
            return this.intEnable0;
          case INTF0:
            return this.intForce0;
          case INTS0:
            return this.intStatus0;
          case INTE1:
            return this.intEnable1;
          case INTF1:
            return this.intForce1;
          case INTS1:
            return this.intStatus1;
          case CHAN_ABORT:
            return 0;
          case N_CHANNELS:
            return this.channels.length;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if ((offset & 2047) <= CHANNEL_REGISTERS_SIZE) {
          const channelIndex = (offset & 2047) >> 6;
          this.channels[channelIndex].writeUint32(offset & CHANNEL_REGISTERS_MASK, value);
          return;
        }
        switch (offset) {
          case TIMER0:
            this.timer0 = value;
            return;
          case TIMER1:
            this.timer1 = value;
            return;
          case TIMER2:
            this.timer2 = value;
            return;
          case TIMER3:
            this.timer3 = value;
            return;
          case INTR:
          case INTS0:
          case INTS1:
            this.intRaw &= ~this.rawWriteValue;
            this.checkInterrupts();
            return;
          case INTE0:
            this.intEnable0 = value & 65535;
            this.checkInterrupts();
            return;
          case INTF0:
            this.intForce0 = value & 65535;
            this.checkInterrupts();
            return;
          case INTE1:
            this.intEnable1 = value & 65535;
            this.checkInterrupts();
            return;
          case INTF1:
            this.intForce1 = value & 65535;
            this.checkInterrupts();
            return;
          case MULTI_CHAN_TRIGGER:
            for (const chan of this.channels) {
              if (value & 1 << chan.index) {
                chan.start();
              }
            }
            return;
          case CHAN_ABORT:
            for (const chan of this.channels) {
              if (value & 1 << chan.index) {
                chan.abort();
              }
            }
            return;
          default:
            super.writeUint32(offset, value);
        }
      }
      setDREQ(dreqChannel) {
        const { dreq } = this;
        if (!dreq[dreqChannel]) {
          dreq[dreqChannel] = true;
          for (const channel of this.channels) {
            if (channel.treq === dreqChannel && channel.active) {
              channel.scheduleTransfer();
            }
          }
        }
      }
      clearDREQ(dreqChannel) {
        this.dreq[dreqChannel] = false;
      }
      /**
       * Returns the number of microseconds for a cycle of the given DMA timer, or 0 if the timer is disabled.
       */
      getTimer(treq) {
        let dividend = 0, divisor = 1;
        switch (treq) {
          case TREQ.Permanent:
            dividend = 1;
            divisor = 1;
            break;
          case TREQ.Timer0:
            dividend = this.timer0 >>> 16;
            divisor = this.timer0 & 65535;
            break;
          case TREQ.Timer1:
            dividend = this.timer1 >>> 16;
            divisor = this.timer1 & 65535;
            break;
          case TREQ.Timer2:
            dividend = this.timer2 >>> 16;
            divisor = this.timer2 & 65535;
            break;
          case TREQ.Timer3:
            dividend = this.timer3 >>> 36;
            divisor = this.timer3 & 65535;
            break;
        }
        if (divisor === 0) {
          return 0;
        }
        return dividend / divisor * 1e6 / this.rp2040.clkSys;
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.dma_irq_base + 0, !!this.intStatus0);
        this.rp2040.setInterrupt(this.dma_irq_base + 1, !!this.intStatus1);
      }
    };
    exports2.RPDMA = RPDMA;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/io.js
var require_io = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/io.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPIO = void 0;
    var peripheral_12 = require_peripheral();
    var GPIO_CTRL_LAST = 236;
    var INTR0 = 240;
    var PROC0_INTE0 = 256;
    var PROC0_INTF0 = 272;
    var PROC0_INTS0 = 288;
    var PROC0_INTS3 = 300;
    var RPIO = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
      }
      getPinFromOffset(offset) {
        const gpioIndex = offset >>> 3;
        return {
          gpio: this.rp2040.gpio[gpioIndex],
          isCtrl: !!(offset & 4)
        };
      }
      readUint32(offset) {
        if (offset <= GPIO_CTRL_LAST) {
          const { gpio, isCtrl } = this.getPinFromOffset(offset);
          return isCtrl ? gpio.ctrl : gpio.status;
        }
        if (offset >= INTR0 && offset <= PROC0_INTS3) {
          const startIndex = (offset & 15) * 2;
          const register = offset & ~15;
          const { gpio } = this.rp2040;
          let result = 0;
          for (let index = 7; index >= 0; index--) {
            const pin = gpio[index + startIndex];
            if (!pin) {
              continue;
            }
            result <<= 4;
            switch (register) {
              case INTR0:
                result |= pin.irqStatus;
                break;
              case PROC0_INTE0:
                result |= pin.irqEnableMask;
                break;
              case PROC0_INTF0:
                result |= pin.irqForceMask;
                break;
              case PROC0_INTS0:
                result |= pin.irqStatus & pin.irqEnableMask | pin.irqForceMask;
                break;
            }
          }
          return result;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset <= GPIO_CTRL_LAST) {
          const { gpio, isCtrl } = this.getPinFromOffset(offset);
          if (isCtrl) {
            gpio.ctrl = value;
            gpio.checkForUpdates();
          }
          return;
        }
        if (offset >= INTR0 && offset <= PROC0_INTS3) {
          const startIndex = (offset & 15) * 2;
          const register = offset & ~15;
          const { gpio } = this.rp2040;
          for (let index = 0; index < 8; index++) {
            const pin = gpio[index + startIndex];
            if (!pin) {
              continue;
            }
            const pinValue = value >> index * 4 & 15;
            const pinRawWriteValue = this.rawWriteValue >> index * 4 & 15;
            switch (register) {
              case INTR0:
                pin.updateIRQValue(pinRawWriteValue);
                break;
              case PROC0_INTE0:
                if (pin.irqEnableMask !== pinValue) {
                  pin.irqEnableMask = pinValue;
                  this.rp2040.updateIOInterrupt();
                }
                break;
              case PROC0_INTF0:
                if (pin.irqForceMask !== pinValue) {
                  pin.irqForceMask = pinValue;
                  this.rp2040.updateIOInterrupt();
                }
                break;
            }
          }
          return;
        }
        super.writeUint32(offset, value);
      }
    };
    exports2.RPIO = RPIO;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/pads.js
var require_pads = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/pads.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPADS = void 0;
    var peripheral_12 = require_peripheral();
    var VOLTAGE_SELECT = 0;
    var GPIO_FIRST = 4;
    var GPIO_LAST = 120;
    var QSPI_FIRST = 4;
    var QSPI_LAST = 24;
    var RPPADS = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, bank) {
        super(rp2040, name);
        this.bank = bank;
        this.voltageSelect = 0;
        this.firstPadRegister = this.bank === "qspi" ? QSPI_FIRST : GPIO_FIRST;
        this.lastPadRegister = this.bank === "qspi" ? QSPI_LAST : GPIO_LAST;
      }
      getPinFromOffset(offset) {
        const gpioIndex = offset - this.firstPadRegister >>> 2;
        if (this.bank === "qspi") {
          return this.rp2040.qspi[gpioIndex];
        } else {
          return this.rp2040.gpio[gpioIndex];
        }
      }
      readUint32(offset) {
        if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
          const gpio = this.getPinFromOffset(offset);
          return gpio.padValue;
        }
        switch (offset) {
          case VOLTAGE_SELECT:
            return this.voltageSelect;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
          const gpio = this.getPinFromOffset(offset);
          const oldInputEnable = gpio.inputEnable;
          gpio.padValue = value;
          gpio.checkForUpdates();
          if (oldInputEnable !== gpio.inputEnable) {
            gpio.refreshInput();
          }
          return;
        }
        switch (offset) {
          case VOLTAGE_SELECT:
            this.voltageSelect = value & 1;
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPPADS = RPPADS;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/pio.js
var require_pio = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/pio.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPIO = exports2.StateMachine = exports2.WaitType = void 0;
    var fifo_1 = require_fifo();
    var peripheral_12 = require_peripheral();
    var CTRL = 0;
    var FSTAT = 4;
    var FDEBUG = 8;
    var FLEVEL = 12;
    var IRQ = 48;
    var IRQ_FORCE = 52;
    var INPUT_SYNC_BYPASS = 56;
    var DBG_PADOUT = 60;
    var DBG_PADOE = 64;
    var DBG_CFGINFO = 68;
    var INSTR_MEM0 = 72;
    var INSTR_MEM31 = 196;
    var INTR = 296;
    var RP2350_INTR = 364;
    var IRQ0_INTE = 300;
    var IRQ0_INTF = 304;
    var IRQ0_INTS = 308;
    var IRQ1_INTE = 312;
    var IRQ1_INTF = 316;
    var IRQ1_INTS = 320;
    var RP2350_GPIOBASE = 360;
    var TXF0 = 16;
    var TXF1 = 20;
    var TXF2 = 24;
    var TXF3 = 28;
    var RXF0 = 32;
    var RXF1 = 36;
    var RXF2 = 40;
    var RXF3 = 44;
    var SM0_CLKDIV = 200;
    var SM0_EXECCTRL = 204;
    var SM0_SHIFTCTRL = 208;
    var SM0_ADDR = 212;
    var SM0_INSTR = 216;
    var SM0_PINCTRL = 220;
    var SM1_CLKDIV = 224;
    var SM1_PINCTRL = 244;
    var SM2_CLKDIV = 248;
    var SM2_PINCTRL = 268;
    var SM3_CLKDIV = 272;
    var SM3_PINCTRL = 292;
    var FSTAT_TXEMPTY = 1 << 24;
    var FSTAT_TXFULL = 1 << 16;
    var FSTAT_RXEMPTY = 1 << 8;
    var FSTAT_RXFULL = 1 << 0;
    var FDEBUG_TXSTALL = 1 << 24;
    var FDEBUG_TXOVER = 1 << 16;
    var FDEBUG_RXUNDER = 1 << 8;
    var FDEBUG_RXSTALL = 1 << 0;
    var SHIFTCTRL_FJOIN_RX = 1 << 31;
    var SHIFTCTRL_FJOIN_TX = 1 << 30;
    var SHIFTCTRL_AUTOPUSH = 1 << 16;
    var SHIFTCTRL_AUTOPULL = 1 << 17;
    var SHIFTCTRL_IN_SHIFTDIR = 1 << 18;
    var SHIFTCTRL_OUT_SHIFTDIR = 1 << 19;
    var EXECCTRL_STATUS_SEL = 1 << 4;
    var EXECCTRL_SIDE_PINDIR = 1 << 29;
    var EXECCTRL_SIDE_EN = 1 << 30;
    var EXECCTRL_EXEC_STALLED = 1 << 31;
    var WaitType;
    (function(WaitType2) {
      WaitType2[WaitType2["None"] = 0] = "None";
      WaitType2[WaitType2["Pin"] = 1] = "Pin";
      WaitType2[WaitType2["rxFIFO"] = 2] = "rxFIFO";
      WaitType2[WaitType2["txFIFO"] = 3] = "txFIFO";
      WaitType2[WaitType2["IRQ"] = 4] = "IRQ";
      WaitType2[WaitType2["Out"] = 5] = "Out";
    })(WaitType || (exports2.WaitType = WaitType = {}));
    function bitReverse(x) {
      x = (x & 1431655765) << 1 | (x & 2863311530) >>> 1;
      x = (x & 858993459) << 2 | (x & 3435973836) >>> 2;
      x = (x & 252645135) << 4 | (x & 4042322160) >>> 4;
      x = (x & 16711935) << 8 | (x & 4278255360) >>> 8;
      x = (x & 65535) << 16 | (x & 4294901760) >>> 16;
      return x >>> 0;
    }
    var StateMachine = class {
      constructor(rp2040, pio, index) {
        this.rp2040 = rp2040;
        this.pio = pio;
        this.index = index;
        this._enabled = false;
        this.x = 0;
        this.y = 0;
        this.pc = 0;
        this.inputShiftReg = 0;
        this.inputShiftCount = 0;
        this.outputShiftReg = 0;
        this.outputShiftCount = 0;
        this.cycles = 0;
        this.execOpcode = 0;
        this.execValid = false;
        this.nextPC = 0;
        this.clockDiv = 256;
        this.curClockPhase = 0;
        this.remainingDelay = 0;
        this.execCtrl = 31 << 12;
        this.shiftCtrl = 3 << 18;
        this.pinCtrl = 5 << 26;
        this.rxFIFO = new fifo_1.FIFO(4);
        this.txFIFO = new fifo_1.FIFO(4);
        this.outPinValues = 0;
        this.outPinDirection = 0;
        this.waiting = false;
        this.waitType = WaitType.None;
        this.waitIndex = 0;
        this.waitPolarity = false;
        this.waitDelay = -1;
        this.waitTargetPio = this.pio;
        this.dreqRx = this.pio.dreqRx_base + this.index;
        this.dreqTx = this.pio.dreqTx_base + this.index;
        this.updateDMARx();
        this.updateDMATx();
      }
      updateDMATx() {
        if (this.txFIFO.full) {
          this.rp2040.dma_clearDREQ(this.dreqTx);
        } else {
          this.rp2040.dma_setDREQ(this.dreqTx);
        }
      }
      updateDMARx() {
        if (this.rxFIFO.empty) {
          this.rp2040.dma_clearDREQ(this.dreqRx);
        } else {
          this.rp2040.dma_setDREQ(this.dreqRx);
        }
      }
      writeFIFO(value) {
        if (this.txFIFO.full) {
          this.pio.fdebug |= FDEBUG_TXOVER << this.index;
          return;
        }
        this.txFIFO.push(value);
        this.updateDMATx();
        this.checkWait();
        if (this.txFIFO.full) {
          this.pio.checkInterrupts();
        }
      }
      readFIFO() {
        if (this.rxFIFO.empty) {
          this.pio.fdebug |= FDEBUG_RXUNDER << this.index;
          return 0;
        }
        const result = this.rxFIFO.pull();
        this.updateDMARx();
        this.checkWait();
        if (this.rxFIFO.empty) {
          this.pio.checkInterrupts();
        }
        return result;
      }
      get status() {
        const statusN = this.execCtrl & 15;
        if (this.execCtrl & EXECCTRL_STATUS_SEL) {
          return this.rxFIFO.itemCount < statusN ? 4294967295 : 0;
        } else {
          return this.txFIFO.itemCount < statusN ? 4294967295 : 0;
        }
      }
      set enabled(value) {
        this._enabled = value;
        if (value) {
          this.pio.machinesRunning |= 1 << this.index;
        } else {
          this.pio.machinesRunning &= ~(1 << this.index);
        }
      }
      get enabled() {
        return this._enabled;
      }
      jmpCondition(condition) {
        switch (condition) {
          // (no condition): Always
          case 0:
            return true;
          // !X: scratch X zero
          case 1:
            return this.x === 0;
          // X--: scratch X non-zero, post-decrement
          case 2: {
            const oldX = this.x;
            this.x = this.x - 1 >>> 0;
            return oldX !== 0;
          }
          // !Y: scratch Y zero
          case 3:
            return this.y === 0;
          // Y--: scratch Y non-zero, post-decrement
          case 4: {
            const oldY = this.y;
            this.y = this.y - 1 >>> 0;
            return oldY !== 0;
          }
          // X!=Y: scratch X not equal scratch Y
          case 5:
            return this.x >>> 0 !== this.y >>> 0;
          // PIN: branch on input pin
          case 6: {
            const { gpio } = this.rp2040;
            const { jmpPin } = this;
            return jmpPin < gpio.length ? gpio[jmpPin].inputValue : false;
          }
          // !OSRE: output shift register not empty
          case 7:
            return this.outputShiftCount < this.pullThreshold;
        }
        this.pio.error(`jmpCondition with unsupported condition: ${condition}`);
        return false;
      }
      get inCountMask() {
        if (!this.pio.isRp2040) {
          const value = this.shiftCtrl & 31;
          return value ? (1 << value >>> 0) - 1 : 4294967295;
        }
        return 4294967295;
      }
      get inPins() {
        const gpioValues = this.rp2040.gpioValues(this.pio.gpiobase);
        const { inBase } = this;
        return inBase ? gpioValues << 32 - inBase | gpioValues >>> inBase : gpioValues;
      }
      inSourceValue(source) {
        switch (source) {
          // PINS
          case 0:
            return this.inPins & this.inCountMask;
          // X (scratch register X)
          case 1:
            return this.x;
          // Y (scratch register Y)
          case 2:
            return this.y;
          // NULL (all zeroes)
          case 3:
            return 0;
          // Reserved
          case 4:
            return 0;
          // Reserved for IN, STATUS for MOV
          case 5:
            return this.status;
          // ISR
          case 6:
            return this.inputShiftReg;
          // OSR
          case 7:
            return this.outputShiftReg;
        }
        this.pio.error(`inSourceValue with unsupported source: ${source}`);
        return 0;
      }
      writeOutValue(destination, value, bitCount) {
        switch (destination) {
          // PINS
          case 0:
            this.setOutPins(value);
            break;
          // X (scratch register X)
          case 1:
            this.x = value;
            break;
          // Y (scratch register Y)
          case 2:
            this.y = value;
            break;
          // NULL (discard data)
          case 3:
            break;
          // PINDIRS
          case 4:
            this.setOutPinDirs(value);
            break;
          // PC
          case 5:
            this.nextPC = value & 31;
            break;
          // ISR (also sets ISR shift counter to Bit count)
          case 6:
            this.inputShiftReg = value;
            this.inputShiftCount = bitCount;
            break;
          // EXEC (Execute OSR shift data as instruction)
          case 7:
            this.execOpcode = value;
            this.execValid = true;
            break;
        }
      }
      get pushThreshold() {
        const value = this.shiftCtrl >> 20 & 31;
        return value ? value : 32;
      }
      get pullThreshold() {
        const value = this.shiftCtrl >> 25 & 31;
        return value ? value : 32;
      }
      get sidesetCount() {
        return this.pinCtrl >> 29 & 7;
      }
      get setCount() {
        return this.pinCtrl >> 26 & 7;
      }
      get outCount() {
        return this.pinCtrl >> 20 & 63;
      }
      get inBase() {
        return this.pinCtrl >> 15 & 31;
      }
      get sidesetBase() {
        return this.pinCtrl >> 10 & 31;
      }
      get setBase() {
        return this.pinCtrl >> 5 & 31;
      }
      get outBase() {
        return this.pinCtrl >> 0 & 31;
      }
      get jmpPin() {
        return this.execCtrl >> 24 & 31;
      }
      get wrapTop() {
        return this.execCtrl >> 12 & 31;
      }
      get wrapBottom() {
        return this.execCtrl >> 7 & 31;
      }
      setOutPinDirs(value) {
        this.outPinDirection = value;
        this.pio.pinDirectionsChanged(value, this.outBase, this.outCount);
      }
      setOutPins(value) {
        this.outPinValues = value;
        this.pio.pinValuesChanged(value, this.outBase, this.outCount);
      }
      outInstruction(arg) {
        const bitCount = arg & 31;
        const destination = arg >> 5;
        if (bitCount === 0) {
          this.writeOutValue(destination, this.outputShiftReg, 32);
          this.outputShiftCount = 32;
        } else {
          if (this.shiftCtrl & SHIFTCTRL_OUT_SHIFTDIR) {
            const value = this.outputShiftReg & (1 << bitCount) - 1;
            this.outputShiftReg >>>= bitCount;
            this.writeOutValue(destination, value, bitCount);
          } else {
            const value = this.outputShiftReg >>> 32 - bitCount;
            this.outputShiftReg <<= bitCount;
            this.writeOutValue(destination, value, bitCount);
          }
          this.outputShiftCount += bitCount;
          if (this.outputShiftCount > 32) {
            this.outputShiftCount = 32;
          }
        }
      }
      executeInstruction(opcode) {
        const arg = opcode & 255;
        switch (opcode >>> 13) {
          /* JMP */
          case 0:
            if (this.jmpCondition(arg >> 5)) {
              this.nextPC = arg & 31;
            }
            break;
          /* WAIT */
          case 1: {
            const polarity = !!(arg & 128);
            const source = arg >> 5 & 3;
            const index = arg & 31;
            switch (source) {
              // TODO(RP2350) PINCTRL_JMP_PIN source
              // GPIO:
              case 0:
                this.wait(WaitType.Pin, polarity, index);
                break;
              // PIN:
              case 1:
                this.wait(WaitType.Pin, polarity, (index + this.inBase) % 32);
                break;
              // IRQ:
              case 2: {
                const { targetPio, irqBit } = this.resolveIrqTarget(index);
                this.wait(WaitType.IRQ, polarity, irqBit, targetPio);
                break;
              }
            }
            break;
          }
          /* IN */
          case 2: {
            const bitCount = arg & 31;
            let sourceValue = this.inSourceValue(arg >> 5);
            if (bitCount == 0) {
              this.inputShiftReg = sourceValue;
              this.inputShiftCount = 32;
            } else {
              sourceValue &= (1 << bitCount) - 1;
              if (this.shiftCtrl & SHIFTCTRL_IN_SHIFTDIR) {
                this.inputShiftReg >>>= bitCount;
                this.inputShiftReg |= sourceValue << 32 - bitCount;
              } else {
                this.inputShiftReg <<= bitCount;
                this.inputShiftReg |= sourceValue;
              }
              this.inputShiftCount += bitCount;
              if (this.inputShiftCount > 32) {
                this.inputShiftCount = 32;
              }
            }
            if (this.shiftCtrl & SHIFTCTRL_AUTOPUSH && this.inputShiftCount >= this.pushThreshold) {
              if (!this.rxFIFO.full) {
                this.rxFIFO.push(this.inputShiftReg);
                this.updateDMARx();
                this.pio.checkInterrupts();
              } else {
                this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
                this.wait(WaitType.rxFIFO, false, this.inputShiftReg);
              }
              this.inputShiftCount = 0;
              this.inputShiftReg = 0;
            }
            break;
          }
          /* OUT */
          case 3: {
            if (this.shiftCtrl & SHIFTCTRL_AUTOPULL && this.outputShiftCount >= this.pullThreshold) {
              this.outputShiftCount = 0;
              if (!this.txFIFO.empty) {
                this.outputShiftReg = this.txFIFO.pull();
                this.updateDMATx();
                this.pio.checkInterrupts();
              } else {
                this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
                this.wait(WaitType.Out, false, arg);
              }
            }
            if (!this.waiting) {
              this.outInstruction(arg);
            }
            break;
          }
          /* PUSH/PULL */
          case 4: {
            const block = !!(arg & 1 << 5);
            const ifFullOrEmpty = !!(arg & 1 << 6);
            if (arg & 31) {
              break;
            }
            if (arg & 128) {
              if (ifFullOrEmpty && this.shiftCtrl & SHIFTCTRL_AUTOPULL && this.outputShiftCount < this.pullThreshold) {
                break;
              }
              if (!this.txFIFO.empty) {
                this.outputShiftReg = this.txFIFO.pull();
                this.updateDMATx();
                this.pio.checkInterrupts();
              } else {
                this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
                if (block) {
                  this.wait(WaitType.txFIFO, false, 0);
                } else {
                  this.outputShiftReg = this.x;
                }
              }
              this.outputShiftCount = 0;
            } else {
              if (ifFullOrEmpty && this.shiftCtrl & SHIFTCTRL_AUTOPUSH && this.inputShiftCount < this.pushThreshold) {
                break;
              }
              if (!this.rxFIFO.full) {
                this.rxFIFO.push(this.inputShiftReg);
                this.updateDMARx();
                this.pio.checkInterrupts();
              } else {
                this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
                if (block) {
                  this.wait(WaitType.rxFIFO, false, this.inputShiftReg);
                }
              }
              this.inputShiftReg = 0;
              this.inputShiftCount = 0;
            }
            break;
          }
          /* MOV */
          case 5: {
            const source = arg & 7;
            const op = arg >> 3 & 3;
            const destination = arg >> 5 & 7;
            const value = this.inSourceValue(source);
            const transformedValue = this.transformMovValue(value, op) >>> 0;
            this.setMovDestination(destination, transformedValue);
            break;
          }
          /* IRQ */
          case 6: {
            if (arg & 128) {
              break;
            }
            const clear = !!(arg & 64);
            const wait = !!(arg & 32);
            const { targetPio, irqBit } = this.resolveIrqTarget(arg & 31);
            if (clear) {
              targetPio.irq &= ~(1 << irqBit);
              targetPio.irqUpdated();
            } else {
              targetPio.irq |= 1 << irqBit;
              targetPio.irqUpdated();
              if (wait) {
                this.wait(WaitType.IRQ, false, irqBit, targetPio);
              }
            }
            break;
          }
          /* SET */
          case 7: {
            const data = arg & 31;
            const destination = arg >> 5;
            switch (destination) {
              case 0:
                this.setSetPins(data);
                break;
              case 1:
                this.x = data;
                break;
              case 2:
                this.y = data;
                break;
              case 4:
                this.setSetPinDirs(data);
                break;
            }
            break;
          }
        }
        const { sidesetCount, execCtrl } = this;
        const delaySideset = opcode >> 8 & 31;
        const sideEn = !!(execCtrl & EXECCTRL_SIDE_EN);
        const delay = delaySideset & (1 << 5 - sidesetCount) - 1;
        if (sidesetCount && (!sideEn || delaySideset & 16)) {
          const sideset = delaySideset >> 5 - sidesetCount;
          this.setSideset(sideset, sideEn ? sidesetCount - 1 : sidesetCount);
        }
        if (this.execValid) {
          this.execValid = false;
          this.remainingDelay += 1;
          this.executeInstruction(this.execOpcode);
        } else if (this.waiting) {
          if (this.waitDelay < 0) {
            this.waitDelay = delay;
          }
          this.checkWait();
        } else {
          this.remainingDelay += delay;
        }
      }
      resolveIrqTarget(irqField) {
        const pio = this.pio;
        if (pio.isRp2040) {
          const rel = !!(irqField & 16);
          const irqBit = rel ? irqField & 4 | (irqField & 3) + this.index & 3 : irqField & 7;
          return { targetPio: pio, irqBit };
        }
        const idxMode = irqField >> 3 & 3;
        const irqNum = irqField & 7;
        switch (idxMode) {
          case 0:
            return { targetPio: pio, irqBit: irqNum };
          case 1: {
            const pioCount = this.rp2040.pio.length;
            const prevPio = this.rp2040.pio[(pio.index + pioCount - 1) % pioCount];
            return { targetPio: prevPio, irqBit: irqNum };
          }
          case 2:
            return { targetPio: pio, irqBit: irqNum & 4 | irqNum + this.index & 3 };
          case 3: {
            const nextPio = this.rp2040.pio[(pio.index + 1) % this.rp2040.pio.length];
            return { targetPio: nextPio, irqBit: irqNum };
          }
          default:
            return { targetPio: pio, irqBit: irqNum };
        }
      }
      wait(type, polarity, index, targetPio) {
        this.waiting = true;
        this.waitType = type;
        this.waitPolarity = polarity;
        this.waitIndex = index;
        this.waitDelay = -1;
        this.waitTargetPio = targetPio !== null && targetPio !== void 0 ? targetPio : this.pio;
      }
      step() {
        if (!this._enabled) {
          return;
        }
        this.curClockPhase += 256;
        if (this.curClockPhase < this.clockDiv) {
          return;
        }
        this.curClockPhase -= this.clockDiv;
        this.cycles++;
        if (this.remainingDelay > 0) {
          this.remainingDelay--;
          return;
        }
        if (this.waiting) {
          this.checkWait();
          if (this.waiting) {
            this.cycles++;
            return;
          }
          if (this.remainingDelay > 0) {
            this.remainingDelay--;
            return;
          }
        }
        this.pc = this.nextPC & 31;
        this.nextPC = this.pc === this.wrapTop ? this.wrapBottom : this.pc + 1;
        this.executeInstruction(this.pio.instructions[this.pc]);
      }
      setSetPinDirs(value) {
        this.pio.pinDirectionsChanged(value, this.setBase, this.setCount);
      }
      setSetPins(value) {
        this.pio.pinValuesChanged(value, this.setBase, this.setCount);
      }
      setSideset(value, count) {
        if (this.execCtrl & EXECCTRL_SIDE_PINDIR) {
          this.pio.pinDirectionsChanged(value, this.sidesetBase, count);
        } else {
          this.pio.pinValuesChanged(value, this.sidesetBase, count);
        }
      }
      transformMovValue(value, op) {
        switch (op) {
          case 0:
            return value;
          case 1:
            return ~value;
          case 2:
            return bitReverse(value);
          case 3:
          default:
            return value;
        }
      }
      setMovDestination(destination, value) {
        switch (destination) {
          // PINS
          case 0:
            this.setOutPins(value);
            break;
          // X (scratch register X)
          case 1:
            this.x = value;
            break;
          // Y (scratch register Y)
          case 2:
            this.y = value;
            break;
          // reserved (discard data)
          case 3:
            break;
          // EXEC
          case 4:
            this.execOpcode = value;
            this.execValid = true;
            break;
          // PC
          case 5:
            this.nextPC = value & 31;
            break;
          // ISR (Input shift counter is reset to 0 by this operation, i.e. empty)
          case 6:
            this.inputShiftReg = value;
            this.inputShiftCount = 0;
            break;
          // OSR (Output shift counter is reset to 0 by this operation, i.e. full)
          case 7:
            this.outputShiftReg = value;
            this.outputShiftCount = 0;
            break;
        }
      }
      readUint32(offset) {
        switch (offset + SM0_CLKDIV) {
          case SM0_CLKDIV:
            return this.clockDiv / 256 << 16 | (this.clockDiv & 255) << 8 >>> 0;
          case SM0_EXECCTRL:
            return this.execCtrl;
          case SM0_SHIFTCTRL:
            return this.shiftCtrl;
          case SM0_ADDR:
            return this.pc;
          case SM0_INSTR:
            return this.pio.instructions[this.pc];
          case SM0_PINCTRL:
            return this.pinCtrl;
        }
        this.pio.error(`Read from invalid state machine register: ${offset}`);
        return 0;
      }
      writeUint32(offset, value) {
        switch (offset + SM0_CLKDIV) {
          case SM0_CLKDIV:
            this.clockDiv = (value >>> 16) * 256 + (value >>> 8 & 255);
            break;
          case SM0_EXECCTRL:
            this.execCtrl = (value & 2147483647 | this.execCtrl & 2147483648) >>> 0;
            break;
          case SM0_SHIFTCTRL:
            if (value >>> 30 ^ this.shiftCtrl >>> 30) {
              if (value & SHIFTCTRL_FJOIN_RX) {
                this.rxFIFO = new fifo_1.FIFO(8);
                this.txFIFO = new fifo_1.FIFO(0);
              } else if (value & SHIFTCTRL_FJOIN_TX) {
                this.rxFIFO = new fifo_1.FIFO(0);
                this.txFIFO = new fifo_1.FIFO(8);
              } else {
                this.rxFIFO = new fifo_1.FIFO(4);
                this.txFIFO = new fifo_1.FIFO(4);
              }
              this.updateDMATx();
              this.updateDMARx();
            }
            this.shiftCtrl = value;
            break;
          case SM0_ADDR:
            break;
          case SM0_INSTR:
            this.executeInstruction(value & 65535);
            if (this.waiting) {
              this.execCtrl |= EXECCTRL_EXEC_STALLED;
            }
            break;
          case SM0_PINCTRL:
            this.pinCtrl = value;
            break;
          default:
            this.pio.error(`Write to invalid state machine register: ${offset}`);
        }
      }
      get fifoStat() {
        const result = (this.txFIFO.empty ? FSTAT_TXEMPTY : 0) | (this.txFIFO.full ? FSTAT_TXFULL : 0) | (this.rxFIFO.empty ? FSTAT_RXEMPTY : 0) | (this.rxFIFO.full ? FSTAT_RXFULL : 0);
        return result << this.index;
      }
      restart() {
        this.cycles = 0;
        this.curClockPhase = 0;
        this.remainingDelay = 0;
        this.inputShiftCount = 0;
        this.outputShiftCount = 32;
        this.inputShiftReg = 0;
        this.waiting = false;
      }
      clkDivRestart() {
        this.curClockPhase = 0;
      }
      checkWait() {
        if (!this.waiting) {
          return;
        }
        switch (this.waitType) {
          case WaitType.IRQ: {
            const targetPio = this.waitTargetPio;
            const irqValue = !!(targetPio.irq & 1 << this.waitIndex);
            if (irqValue === this.waitPolarity) {
              this.waiting = false;
              if (irqValue) {
                targetPio.irq &= ~(1 << this.waitIndex);
              }
              if (targetPio !== this.pio) {
                targetPio.irqUpdated();
              }
            }
            break;
          }
          case WaitType.Pin: {
            if (this.waitIndex < this.rp2040.gpio.length && this.rp2040.gpio[this.waitIndex + this.pio.gpiobase].inputValue === this.waitPolarity) {
              this.waiting = false;
            }
            break;
          }
          case WaitType.rxFIFO: {
            if (!this.rxFIFO.full) {
              this.rxFIFO.push(this.waitIndex);
              this.waiting = false;
              this.updateDMARx();
              this.pio.checkInterrupts();
            }
            break;
          }
          case WaitType.txFIFO: {
            if (!this.txFIFO.empty) {
              this.outputShiftReg = this.txFIFO.pull();
              this.waiting = false;
              this.updateDMATx();
              this.pio.checkInterrupts();
            }
            break;
          }
          case WaitType.Out: {
            if (!this.txFIFO.empty) {
              this.outputShiftReg = this.txFIFO.pull();
              this.outInstruction(this.waitIndex);
              this.waiting = false;
              this.updateDMATx();
              this.pio.checkInterrupts();
            }
            break;
          }
        }
        if (!this.waiting) {
          this.remainingDelay += this.waitDelay;
          this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
        }
      }
    };
    exports2.StateMachine = StateMachine;
    var RPPIO = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, firstIrq, index, dreqRx_base, dreqTx_base) {
        super(rp2040, name);
        this.firstIrq = firstIrq;
        this.index = index;
        this.dreqRx_base = dreqRx_base;
        this.dreqTx_base = dreqTx_base;
        this.instructions = new Uint32Array(32);
        this.machines = [
          new StateMachine(this.rp2040, this, 0),
          new StateMachine(this.rp2040, this, 1),
          new StateMachine(this.rp2040, this, 2),
          new StateMachine(this.rp2040, this, 3)
        ];
        this.machinesRunning = 0;
        this.fdebug = 0;
        this.inputSyncBypass = 0;
        this.irq = 0;
        this.isRp2040 = this.rp2040.identifier == "rp2040";
        this.gpiobase = 0;
        this.pinValues = 0;
        this.pinDirections = 0;
        this.oldPinValues = 0;
        this.oldPinDirections = 0;
        this.runTimer = null;
        this.irq_reg_offset = 0;
        this.irq0IntEnable = 0;
        this.irq0IntForce = 0;
        this.irq1IntEnable = 0;
        this.irq1IntForce = 0;
        switch (rp2040.identifier) {
          case "rp2040":
            break;
          case "rp2350":
            this.irq_reg_offset = RP2350_INTR - INTR;
            break;
          default:
            throw new Error("Unknown chip id");
        }
      }
      get stopped() {
        return !this.machinesRunning;
      }
      get intRaw() {
        return (this.irq & 15) << 8 | (!this.machines[3].txFIFO.full ? 128 : 0) | (!this.machines[2].txFIFO.full ? 64 : 0) | (!this.machines[1].txFIFO.full ? 32 : 0) | (!this.machines[0].txFIFO.full ? 16 : 0) | (!this.machines[3].rxFIFO.empty ? 8 : 0) | (!this.machines[2].rxFIFO.empty ? 4 : 0) | (!this.machines[1].rxFIFO.empty ? 2 : 0) | (!this.machines[0].rxFIFO.empty ? 1 : 0);
      }
      get irq0IntStatus() {
        return this.intRaw & this.irq0IntEnable | this.irq0IntForce;
      }
      get irq1IntStatus() {
        return this.intRaw & this.irq1IntEnable | this.irq1IntForce;
      }
      readUint32(offset) {
        if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
          return this.machines[0].readUint32(offset - SM0_CLKDIV);
        }
        if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
          return this.machines[1].readUint32(offset - SM1_CLKDIV);
        }
        if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
          return this.machines[2].readUint32(offset - SM2_CLKDIV);
        }
        if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
          return this.machines[3].readUint32(offset - SM3_CLKDIV);
        }
        switch (offset) {
          case CTRL:
            return this.machinesRunning;
          case FSTAT:
            return this.machines[0].fifoStat | this.machines[1].fifoStat | this.machines[2].fifoStat | this.machines[3].fifoStat;
          case FDEBUG:
            return this.fdebug;
          case FLEVEL:
            return this.machines[0].txFIFO.itemCount & 15 | (this.machines[0].rxFIFO.itemCount & 15) << 4 | (this.machines[1].txFIFO.itemCount & 15) << 8 | (this.machines[1].rxFIFO.itemCount & 15) << 12 | (this.machines[2].txFIFO.itemCount & 15) << 16 | (this.machines[2].rxFIFO.itemCount & 15) << 20 | (this.machines[3].txFIFO.itemCount & 15) << 24 | (this.machines[3].rxFIFO.itemCount & 15) << 28;
          case RXF0:
            return this.machines[0].readFIFO();
          case RXF1:
            return this.machines[1].readFIFO();
          case RXF2:
            return this.machines[2].readFIFO();
          case RXF3:
            return this.machines[3].readFIFO();
          case IRQ:
            return this.irq;
          case IRQ_FORCE:
            return 0;
          case INPUT_SYNC_BYPASS:
            return this.inputSyncBypass;
          case DBG_PADOUT:
            return this.pinValues;
          case DBG_PADOE:
            return this.pinDirections;
          case DBG_CFGINFO:
            return 2098180;
          case INTR + this.irq_reg_offset:
            return this.intRaw;
          case IRQ0_INTE + this.irq_reg_offset:
            return this.irq0IntEnable;
          case IRQ0_INTF + this.irq_reg_offset:
            return this.irq0IntForce;
          case IRQ0_INTS + this.irq_reg_offset:
            return this.irq0IntStatus;
          case IRQ1_INTE + this.irq_reg_offset:
            return this.irq1IntEnable;
          case IRQ1_INTF + this.irq_reg_offset:
            return this.irq1IntForce;
          case IRQ1_INTS + this.irq_reg_offset:
            return this.irq1IntStatus;
          case RP2350_GPIOBASE:
            if (!this.isRp2040) {
              return this.gpiobase;
            }
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset >= INSTR_MEM0 && offset <= INSTR_MEM31) {
          const index = offset - INSTR_MEM0 >> 2;
          this.instructions[index] = value & 65535;
          return;
        }
        if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
          this.machines[0].writeUint32(offset - SM0_CLKDIV, value);
          return;
        }
        if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
          this.machines[1].writeUint32(offset - SM1_CLKDIV, value);
          return;
        }
        if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
          this.machines[2].writeUint32(offset - SM2_CLKDIV, value);
          return;
        }
        if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
          this.machines[3].writeUint32(offset - SM3_CLKDIV, value);
          return;
        }
        switch (offset) {
          case CTRL: {
            for (let index = 0; index < 4; index++) {
              this.machines[index].enabled = value & 1 << index ? true : false;
              if (value & 1 << 4 + index) {
                this.machines[index].restart();
              }
              if (value & 1 << 8 + index) {
                this.machines[index].clkDivRestart();
              }
            }
            if (!this.isRp2040) {
              const enableSm = !!(value & 1 << 24);
              const disableSm = !!(value & 1 << 25);
              const clkDivRestart = !!(value & 1 << 26);
              const pioCount = this.rp2040.pio.length;
              let affectedPio = this.rp2040.pio[(this.index + pioCount - 1) % pioCount];
              let affectedMachines = value >>> 16;
              for (let prevNext = 0; prevNext <= 1; prevNext++) {
                for (let index = 0; index < 4; index++) {
                  if (affectedMachines & 1 << index) {
                    if (enableSm)
                      affectedPio.machines[index].enabled = true;
                    if (disableSm)
                      affectedPio.machines[index].enabled = false;
                    if (clkDivRestart)
                      affectedPio.machines[index].clkDivRestart();
                  }
                }
                affectedPio = this.rp2040.pio[(this.index + 1) % pioCount];
                affectedMachines = value >>> 20;
              }
            }
            break;
          }
          case FDEBUG:
            this.fdebug &= ~this.rawWriteValue;
            break;
          case TXF0:
            this.machines[0].writeFIFO(value);
            break;
          case TXF1:
            this.machines[1].writeFIFO(value);
            break;
          case TXF2:
            this.machines[2].writeFIFO(value);
            break;
          case TXF3:
            this.machines[3].writeFIFO(value);
            break;
          case IRQ:
            this.irq &= ~this.rawWriteValue;
            this.irqUpdated();
            break;
          case INPUT_SYNC_BYPASS:
            this.inputSyncBypass = value;
            break;
          case IRQ_FORCE:
            this.irq |= value;
            this.irqUpdated();
            break;
          case IRQ0_INTE + this.irq_reg_offset:
            this.irq0IntEnable = value & 4095;
            this.checkInterrupts();
            break;
          case IRQ0_INTF + this.irq_reg_offset:
            this.irq0IntForce = value & 4095;
            this.checkInterrupts();
            break;
          case IRQ1_INTE + this.irq_reg_offset:
            this.irq1IntEnable = value & 4095;
            this.checkInterrupts();
            break;
          case IRQ1_INTF + this.irq_reg_offset:
            this.irq1IntForce = value & 4095;
            this.checkInterrupts();
            break;
          case RP2350_GPIOBASE:
            if (this.rp2040.identifier != "rp2040") {
              this.gpiobase = value & 16;
              break;
            }
          default:
            super.writeUint32(offset, value);
        }
      }
      getPinValue(chip_gpio_index) {
        const index = chip_gpio_index - this.gpiobase;
        if (index < 0 || index > 31)
          return false;
        return !!(this.pinValues & 1 << index);
      }
      getPinOutputEnabled(chip_gpio_index) {
        const index = chip_gpio_index - this.gpiobase;
        if (index < 0 || index > 31)
          return false;
        return !!(this.pinDirections & 1 << index);
      }
      pinValuesChanged(value, firstPin, count) {
        const mask = count > 31 ? 4294967295 : (1 << count) - 1 << firstPin;
        const newValue = (this.pinValues & ~mask | value << firstPin & mask) & (this.isRp2040 ? 1073741823 : 4294967295);
        this.pinValues = newValue;
      }
      pinDirectionsChanged(value, firstPin, count) {
        const mask = count > 31 ? 4294967295 : (1 << count) - 1 << firstPin;
        const newValue = (this.pinDirections & ~mask | value << firstPin & mask) & (this.isRp2040 ? 1073741823 : 4294967295);
        this.pinDirections = newValue;
      }
      checkInterrupts() {
        const { firstIrq } = this;
        this.rp2040.setInterrupt(firstIrq, !!this.irq0IntStatus);
        this.rp2040.setInterrupt(firstIrq + 1, !!this.irq1IntStatus);
      }
      irqUpdated() {
        for (const machine of this.machines) {
          machine.checkWait();
        }
        this.checkInterrupts();
      }
      checkChangedPins() {
        const changedPins = this.oldPinDirections ^ this.pinDirections | this.oldPinValues ^ this.pinValues;
        if (changedPins) {
          this.oldPinDirections = this.pinDirections;
          this.oldPinValues = this.pinValues;
          const { gpio } = this.rp2040;
          for (let pinIndex = 0; pinIndex < 32; pinIndex++) {
            if (changedPins & 1 << pinIndex) {
              gpio[pinIndex + this.gpiobase].checkForUpdates();
            }
          }
        }
      }
      step() {
        if (this.stopped) {
          return;
        }
        for (const machine of this.machines) {
          machine.step();
        }
        this.checkChangedPins();
      }
      stop() {
        for (const machine of this.machines) {
          machine.enabled = false;
        }
        if (this.runTimer) {
          clearTimeout(this.runTimer);
          this.runTimer = null;
        }
      }
    };
    exports2.RPPIO = RPPIO;
  }
});

// node_modules/rp2350js/dist/cjs/utils/timer32.js
var require_timer32 = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/timer32.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.Timer32PeriodicAlarm = exports2.Timer32 = exports2.TimerMode = void 0;
    var TimerMode;
    (function(TimerMode2) {
      TimerMode2[TimerMode2["Increment"] = 0] = "Increment";
      TimerMode2[TimerMode2["Decrement"] = 1] = "Decrement";
      TimerMode2[TimerMode2["ZigZag"] = 2] = "ZigZag";
    })(TimerMode || (exports2.TimerMode = TimerMode = {}));
    var Timer32 = class {
      constructor(label, clock, baseFreq) {
        this.label = label;
        this.clock = clock;
        this.baseFreq = baseFreq;
        this.baseValue = 0;
        this.baseNanos = 0;
        this.topValue = 4294967295;
        this.prescalerValue = 1;
        this.timerMode = TimerMode.Increment;
        this.enabled = true;
        this.listeners = [];
      }
      reset() {
        this.baseNanos = this.clock.nanos;
        this.baseValue = 0;
        this.updated();
      }
      set(value, zigZagDown = false) {
        this.baseValue = zigZagDown ? this.topValue * 2 - value : value;
        this.baseNanos = this.clock.nanos;
        this.updated();
      }
      /**
       * Advances the counter by the given amount. Note that this will
       * decrease the counter if the timer is running in Decrement mode.
       *
       * @param delta The value to add to the counter. Can be negative.
       */
      advance(delta) {
        this.baseValue += delta;
      }
      get rawCounter() {
        const { baseFreq, prescalerValue, baseNanos, baseValue, enabled, timerMode } = this;
        if (!baseFreq || !prescalerValue || !enabled) {
          return this.baseValue;
        }
        const zigzag = timerMode == TimerMode.ZigZag;
        const ticks = (this.clock.nanos - baseNanos) / 1e9 * (baseFreq / prescalerValue);
        const topModulo = zigzag ? this.topValue * 2 : this.topValue + 1;
        const delta = timerMode == TimerMode.Decrement ? topModulo - ticks % topModulo : ticks;
        let currentValue = Math.round(baseValue + delta);
        if (this.topValue != 4294967295) {
          currentValue %= topModulo;
        }
        return currentValue;
      }
      get counter() {
        let currentValue = this.rawCounter;
        if (this.timerMode == TimerMode.ZigZag && currentValue > this.topValue) {
          currentValue = this.topValue * 2 - currentValue;
        }
        return currentValue >>> 0;
      }
      get top() {
        return this.topValue;
      }
      set top(value) {
        const { counter } = this;
        this.topValue = value;
        this.set(counter <= this.topValue ? counter : 0);
      }
      get frequency() {
        return this.baseFreq;
      }
      set frequency(value) {
        this.baseValue = this.counter;
        this.baseNanos = this.clock.nanos;
        this.baseFreq = value;
        this.updated();
      }
      get prescaler() {
        return this.prescalerValue;
      }
      set prescaler(value) {
        this.baseValue = this.counter;
        this.baseNanos = this.clock.nanos;
        this.enabled = this.prescalerValue !== 0;
        this.prescalerValue = value;
        this.updated();
      }
      toNanos(cycles) {
        const { baseFreq, prescalerValue } = this;
        return cycles * 1e9 / (baseFreq / prescalerValue);
      }
      get enable() {
        return this.enabled;
      }
      set enable(value) {
        if (value !== this.enabled) {
          if (value) {
            this.baseNanos = this.clock.nanos;
          } else {
            this.baseValue = this.counter;
          }
          this.enabled = value;
          this.updated();
        }
      }
      get mode() {
        return this.timerMode;
      }
      set mode(value) {
        if (this.timerMode !== value) {
          const { counter } = this;
          this.timerMode = value;
          this.set(counter);
        }
      }
      updated() {
        for (const listener of this.listeners) {
          listener();
        }
      }
    };
    exports2.Timer32 = Timer32;
    var Timer32PeriodicAlarm = class {
      constructor(label, timer, callback) {
        this.label = label;
        this.timer = timer;
        this.callback = callback;
        this.targetValue = 0;
        this.enabled = false;
        this.warnedZeroInterval = false;
        this.handleAlarm = () => {
          this.callback();
          if (this.enabled && this.timer.enable) {
            this.schedule();
          }
        };
        this.update = () => {
          this.cancel();
          if (this.enabled && this.timer.enable) {
            this.schedule();
          }
        };
        this.clockAlarm = this.timer.clock.createAlarm(this.handleAlarm);
        timer.listeners.push(this.update);
      }
      get enable() {
        return this.enabled;
      }
      set enable(value) {
        if (value !== this.enabled) {
          this.enabled = value;
          if (value && this.timer.enable) {
            this.schedule();
          } else {
            this.cancel();
          }
        }
      }
      get target() {
        return this.targetValue;
      }
      set target(value) {
        if (value === this.targetValue) {
          return;
        }
        this.targetValue = value;
        if (this.enabled && this.timer.enable) {
          this.cancel();
          this.schedule();
        }
      }
      schedule() {
        const { timer, targetValue } = this;
        const { top, mode, rawCounter } = timer;
        let cycleDelta;
        if (mode === TimerMode.ZigZag) {
          const period = top * 2 || 1;
          const distance = (crossing) => {
            const d = (crossing - rawCounter) % period;
            return d <= 0 ? d + period : d;
          };
          cycleDelta = Math.min(distance(targetValue), distance(period - targetValue));
        } else {
          const period = top + 1;
          cycleDelta = mode === TimerMode.Decrement ? rawCounter - targetValue : targetValue - rawCounter;
          cycleDelta = (cycleDelta % period + period) % period;
          if (cycleDelta === 0) {
            cycleDelta = period;
          }
        }
        if (targetValue > top) {
          return;
        }
        const cyclesToAlarm = cycleDelta;
        const nanosToAlarm = timer.toNanos(cyclesToAlarm);
        if (nanosToAlarm <= 0 && !this.warnedZeroInterval) {
          this.warnedZeroInterval = true;
          console.warn(`Timer32PeriodicAlarm(${this.label}): scheduling with a ${nanosToAlarm}ns interval (target=${targetValue}, rawCounter=${rawCounter}); this may cause an infinite reschedule loop`);
        }
        this.clockAlarm.schedule(nanosToAlarm);
      }
      cancel() {
        this.clockAlarm.cancel();
      }
    };
    exports2.Timer32PeriodicAlarm = Timer32PeriodicAlarm;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/ppb.js
var require_ppb = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/ppb.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPPB = exports2.SHPR3 = exports2.SHPR2 = exports2.VTOR = exports2.ICSR = exports2.CPUID = void 0;
    var irq_1 = require_irq();
    var timer32_1 = require_timer32();
    var peripheral_12 = require_peripheral();
    exports2.CPUID = 3328;
    exports2.ICSR = 3332;
    exports2.VTOR = 3336;
    exports2.SHPR2 = 3356;
    exports2.SHPR3 = 3360;
    var SYST_CSR = 16;
    var SYST_RVR = 20;
    var SYST_CVR = 24;
    var SYST_CALIB = 28;
    var NVIC_ISER = 256;
    var NVIC_ICER = 384;
    var NVIC_ISPR = 512;
    var NVIC_ICPR = 640;
    var NVIC_IPR0 = 1024;
    var NVIC_IPR1 = 1028;
    var NVIC_IPR2 = 1032;
    var NVIC_IPR3 = 1036;
    var NVIC_IPR4 = 1040;
    var NVIC_IPR5 = 1044;
    var NVIC_IPR6 = 1048;
    var NVIC_IPR7 = 1052;
    var NMIPENDSET = 1 << 31;
    var PENDSVSET = 1 << 28;
    var PENDSVCLR = 1 << 27;
    var PENDSTSET = 1 << 26;
    var PENDSTCLR = 1 << 25;
    var ISRPREEMPT = 1 << 23;
    var ISRPENDING = 1 << 22;
    var VECTPENDING_SHIFT = 12;
    var VECTACTIVE_MASK = 511;
    var VECTACTIVE_SHIFT = 0;
    var RPPPB = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
        this.systickCountFlag = false;
        this.systickClkSource = false;
        this.systickIntEnable = false;
        this.systickReload = 0;
        this.systickTimer = new timer32_1.Timer32("PPB_systick_timer", this.rp2040.clock, this.rp2040.clkSys);
        this.systickAlarm = new timer32_1.Timer32PeriodicAlarm("PPB_systick_alarm", this.systickTimer, () => {
          this.systickCountFlag = true;
          if (this.systickIntEnable) {
            const rp20402 = this.rp2040;
            rp20402.core0.pendingSystick = true;
            rp20402.core0.interruptsUpdated = true;
          }
          this.systickTimer.set(this.systickReload);
        });
        this.systickTimer.top = 16777215;
        this.systickTimer.mode = timer32_1.TimerMode.Decrement;
        this.systickAlarm.target = 0;
        this.systickAlarm.enable = true;
        this.reset();
      }
      reset() {
        this.writeUint32ViaCore(SYST_CSR, 0, 0);
        this.writeUint32ViaCore(SYST_RVR, 16777215, 0);
        this.systickTimer.set(16777215);
      }
      readUint32ViaCore(offset, _core) {
        const rp2040 = this.rp2040;
        const core = rp2040.core[_core];
        switch (offset) {
          case exports2.CPUID:
            return 1091356161;
          /* Verified against actual hardware */
          case exports2.ICSR: {
            const pendingInterrupts = core.pendingInterrupts || core.pendingPendSV || core.pendingSystick || core.pendingSVCall;
            const vectPending = core.vectPending;
            return (core.pendingNMI ? NMIPENDSET : 0) | (core.pendingPendSV ? PENDSVSET : 0) | (core.pendingSystick ? PENDSTSET : 0) | (pendingInterrupts ? ISRPENDING : 0) | vectPending << VECTPENDING_SHIFT | (core.IPSR & VECTACTIVE_MASK) << VECTACTIVE_SHIFT;
          }
          case exports2.VTOR:
            return core.VTOR;
          /* NVIC */
          case NVIC_ISPR:
            return core.pendingInterrupts >>> 0;
          case NVIC_ICPR:
            return core.pendingInterrupts >>> 0;
          case NVIC_ISER:
            return core.enabledInterrupts >>> 0;
          case NVIC_ICER:
            return core.enabledInterrupts >>> 0;
          case NVIC_IPR0:
          case NVIC_IPR1:
          case NVIC_IPR2:
          case NVIC_IPR3:
          case NVIC_IPR4:
          case NVIC_IPR5:
          case NVIC_IPR6:
          case NVIC_IPR7: {
            const regIndex = offset - NVIC_IPR0 >> 2;
            let result = 0;
            for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
              const interruptNumber = regIndex * 4 + byteIndex;
              for (let priority = 0; priority < core.interruptPriorities.length; priority++) {
                if (core.interruptPriorities[priority] & 1 << interruptNumber) {
                  result |= priority << 8 * byteIndex + 6;
                }
              }
            }
            return result;
          }
          case exports2.SHPR2:
            return core.SHPR2;
          case exports2.SHPR3:
            return core.SHPR3;
          /* SysTick */
          case SYST_CSR: {
            const countFlagValue = this.systickCountFlag ? 1 << 16 : 0;
            const clkSourceValue = this.systickClkSource ? 1 << 2 : 0;
            const tickIntValue = this.systickIntEnable ? 1 << 1 : 0;
            const enableFlagValue = this.systickTimer.enable ? 1 << 0 : 0;
            this.systickCountFlag = false;
            return countFlagValue | clkSourceValue | tickIntValue | enableFlagValue;
          }
          case SYST_CVR:
            return this.systickTimer.counter;
          case SYST_RVR:
            return this.systickReload;
          case SYST_CALIB:
            return 9999;
        }
        return super.readUint32ViaCore(offset, _core);
      }
      writeUint32ViaCore(offset, value, _core) {
        const rp2040 = this.rp2040;
        const core = rp2040.core[_core];
        const hardwareInterruptMask = (1 << irq_1.MAX_HARDWARE_IRQ) - 1;
        switch (offset) {
          case exports2.ICSR:
            if (value & NMIPENDSET) {
              core.pendingNMI = true;
              core.interruptsUpdated = true;
            }
            if (value & PENDSVSET) {
              core.pendingPendSV = true;
              core.interruptsUpdated = true;
            }
            if (value & PENDSVCLR) {
              core.pendingPendSV = false;
            }
            if (value & PENDSTSET) {
              core.pendingSystick = true;
              core.interruptsUpdated = true;
            }
            if (value & PENDSTCLR) {
              core.pendingSystick = false;
            }
            return;
          case exports2.VTOR:
            core.VTOR = value;
            return;
          /* NVIC */
          case NVIC_ISPR:
            core.pendingInterrupts |= value;
            core.interruptsUpdated = true;
            return;
          case NVIC_ICPR:
            core.pendingInterrupts &= ~value | hardwareInterruptMask;
            return;
          case NVIC_ISER:
            core.enabledInterrupts |= value;
            core.interruptsUpdated = true;
            return;
          case NVIC_ICER:
            core.enabledInterrupts &= ~value;
            return;
          case NVIC_IPR0:
          case NVIC_IPR1:
          case NVIC_IPR2:
          case NVIC_IPR3:
          case NVIC_IPR4:
          case NVIC_IPR5:
          case NVIC_IPR6:
          case NVIC_IPR7: {
            const regIndex = offset - NVIC_IPR0 >> 2;
            for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
              const interruptNumber = regIndex * 4 + byteIndex;
              const newPriority = value >> 8 * byteIndex + 6 & 3;
              for (let priority = 0; priority < core.interruptPriorities.length; priority++) {
                core.interruptPriorities[priority] &= ~(1 << interruptNumber);
              }
              core.interruptPriorities[newPriority] |= 1 << interruptNumber;
            }
            core.interruptsUpdated = true;
            return;
          }
          case exports2.SHPR2:
            core.SHPR2 = value;
            return;
          case exports2.SHPR3:
            core.SHPR3 = value;
            return;
          // SysTick
          case SYST_CSR:
            this.systickClkSource = value & 1 << 2 ? true : false;
            this.systickIntEnable = value & 1 << 1 ? true : false;
            this.systickTimer.enable = value & 1 << 0 ? true : false;
            return;
          case SYST_CVR:
            this.systickTimer.set(0);
            return;
          case SYST_RVR:
            this.systickReload = value;
            return;
          default:
            super.writeUint32ViaCore(offset, value, _core);
        }
      }
    };
    exports2.RPPPB = RPPPB;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/pwm.js
var require_pwm = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/pwm.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPWM = void 0;
    var timer32_1 = require_timer32();
    var peripheral_12 = require_peripheral();
    var CHn_CSR = 0;
    var CHn_DIV = 4;
    var CHn_CTR = 8;
    var CHn_CC = 12;
    var CHn_TOP = 16;
    var EN = 160;
    var INTR = 164;
    var INTE = 168;
    var INTF = 172;
    var INTS = 176;
    var INT_MASK = 255;
    var CSR_PH_ADV = 1 << 7;
    var CSR_PH_RET = 1 << 6;
    var CSR_DIVMODE_SHIFT = 4;
    var CSR_DIVMODE_MASK = 3;
    var CSR_B_INV = 1 << 3;
    var CSR_A_INV = 1 << 2;
    var CSR_PH_CORRECT = 1 << 1;
    var CSR_EN = 1 << 0;
    var PWMDivMode;
    (function(PWMDivMode2) {
      PWMDivMode2[PWMDivMode2["FreeRunning"] = 0] = "FreeRunning";
      PWMDivMode2[PWMDivMode2["BGated"] = 1] = "BGated";
      PWMDivMode2[PWMDivMode2["BRisingEdge"] = 2] = "BRisingEdge";
      PWMDivMode2[PWMDivMode2["BFallingEdge"] = 3] = "BFallingEdge";
    })(PWMDivMode || (PWMDivMode = {}));
    var PWMChannel = class {
      constructor(pwm, clock, index) {
        this.pwm = pwm;
        this.clock = clock;
        this.index = index;
        this.timer = new timer32_1.Timer32(`PWM_Ch${this.index}_timer`, this.clock, this.pwm.clockFreq);
        this.alarmA = new timer32_1.Timer32PeriodicAlarm(`PWM_Ch${this.index}_alarmA`, this.timer, () => {
          this.setA(false);
        });
        this.alarmB = new timer32_1.Timer32PeriodicAlarm(`PWM_Ch${this.index}_alarmB`, this.timer, () => {
          this.setB(false);
        });
        this.alarmBottom = new timer32_1.Timer32PeriodicAlarm(`PWM_Ch${this.index}_alarmBottom`, this.timer, () => this.wrap());
        this.csr = 0;
        this.div = 0;
        this.cc = 0;
        this.top = 0;
        this.lastBValue = false;
        this.countingUp = true;
        this.ccUpdated = false;
        this.topUpdated = false;
        this.tickCounter = 0;
        this.divMode = PWMDivMode.FreeRunning;
        this.pinA1 = this.index * 2;
        this.pinB1 = this.index * 2 + 1;
        this.pinA2 = this.index < 7 ? 16 + this.index * 2 : -1;
        this.pinB2 = this.index < 7 ? 16 + this.index * 2 + 1 : -1;
        this.alarmA.enable = true;
        this.alarmB.enable = true;
        this.alarmBottom.enable = true;
      }
      readRegister(offset) {
        switch (offset) {
          case CHn_CSR:
            return this.csr;
          case CHn_DIV:
            return this.div;
          case CHn_CTR:
            return this.timer.counter;
          case CHn_CC:
            return this.cc;
          case CHn_TOP:
            return this.top;
        }
        return 0;
      }
      writeRegister(offset, value) {
        switch (offset) {
          case CHn_CSR:
            if (value & CSR_EN && !(this.csr & CSR_EN)) {
              this.updateDoubleBuffered();
            }
            this.csr = value & ~(CSR_PH_ADV | CSR_PH_RET);
            if (this.csr & CSR_PH_ADV) {
              this.timer.advance(1);
            }
            if (this.csr & CSR_PH_RET) {
              this.timer.advance(-1);
            }
            this.divMode = this.csr >> CSR_DIVMODE_SHIFT & CSR_DIVMODE_MASK;
            this.setBDirection(this.divMode === PWMDivMode.FreeRunning);
            this.updateEnable();
            this.lastBValue = this.gpioBValue;
            this.timer.mode = value & CSR_PH_CORRECT ? timer32_1.TimerMode.ZigZag : timer32_1.TimerMode.Increment;
            break;
          case CHn_DIV: {
            this.div = value & 1048575;
            const intValue = value >> 4 & 255;
            const fracValue = value & 15;
            this.timer.prescaler = (intValue ? intValue : 256) + fracValue / 16;
            break;
          }
          case CHn_CTR:
            this.timer.set(value & 65535);
            break;
          case CHn_CC:
            this.cc = value;
            this.ccUpdated = true;
            break;
          case CHn_TOP:
            this.top = value & 65535;
            this.topUpdated = true;
            break;
        }
      }
      reset() {
        this.writeRegister(CHn_CSR, 0);
        this.writeRegister(CHn_DIV, 1 << 4);
        this.writeRegister(CHn_CTR, 0);
        this.writeRegister(CHn_CC, 0);
        this.writeRegister(CHn_TOP, 65535);
        this.countingUp = true;
        this.timer.enable = false;
        this.timer.reset();
      }
      updateDoubleBuffered() {
        if (this.ccUpdated) {
          this.alarmB.target = this.cc >>> 16;
          this.alarmA.target = this.cc & 65535;
          this.ccUpdated = false;
        }
        if (this.topUpdated) {
          this.timer.top = this.top;
          this.topUpdated = false;
        }
      }
      wrap() {
        this.pwm.channelInterrupt(this.index);
        this.updateDoubleBuffered();
        if (!(this.csr & CSR_PH_CORRECT)) {
          this.setA(this.alarmA.target > 0);
          this.setB(this.alarmB.target > 0);
        }
      }
      setA(value) {
        if (this.csr & CSR_A_INV) {
          value = !value;
        }
        this.pwm.gpioSet(this.pinA1, value);
        if (this.pinA2 >= 0) {
          this.pwm.gpioSet(this.pinA2, value);
        }
      }
      setB(value) {
        if (this.csr & CSR_B_INV) {
          value = !value;
        }
        this.pwm.gpioSet(this.pinB1, value);
        if (this.pinB2 >= 0) {
          this.pwm.gpioSet(this.pinB2, value);
        }
      }
      get gpioBValue() {
        return this.pwm.gpioRead(this.pinB1) || (this.pinB2 > 0 ? this.pwm.gpioRead(this.pinB2) : false);
      }
      setBDirection(value) {
        this.pwm.gpioSetDir(this.pinB1, value);
        if (this.pinB2 >= 0) {
          this.pwm.gpioSetDir(this.pinB2, value);
        }
      }
      gpioBChanged() {
        const value = this.gpioBValue;
        if (value === this.lastBValue) {
          return;
        }
        this.lastBValue = value;
        switch (this.divMode) {
          case PWMDivMode.BGated:
            this.updateEnable();
            break;
          case PWMDivMode.BRisingEdge:
            if (value) {
              this.tickCounter++;
            }
            break;
          case PWMDivMode.BFallingEdge:
            if (!value) {
              this.tickCounter++;
            }
            break;
        }
        if (this.tickCounter >= this.timer.prescaler) {
          this.timer.advance(1);
          this.tickCounter -= this.timer.prescaler;
        }
      }
      updateEnable() {
        const { csr, divMode } = this;
        const enable = !!(csr & CSR_EN);
        this.timer.enable = enable && (divMode === PWMDivMode.FreeRunning || divMode === PWMDivMode.BGated && this.gpioBValue);
      }
      set en(value) {
        if (value && !(this.csr & CSR_EN)) {
          this.updateDoubleBuffered();
        }
        if (value) {
          this.csr |= CSR_EN;
        } else {
          this.csr &= ~CSR_EN;
        }
        this.updateEnable();
      }
    };
    var RPPWM = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, pwm_wrap_irq, pwm_dreq_base) {
        super(rp2040, name);
        this.rp2040 = rp2040;
        this.pwm_wrap_irq = pwm_wrap_irq;
        this.pwm_dreq_base = pwm_dreq_base;
        this.channels = [
          new PWMChannel(this, this.rp2040.clock, 0),
          new PWMChannel(this, this.rp2040.clock, 1),
          new PWMChannel(this, this.rp2040.clock, 2),
          new PWMChannel(this, this.rp2040.clock, 3),
          new PWMChannel(this, this.rp2040.clock, 4),
          new PWMChannel(this, this.rp2040.clock, 5),
          new PWMChannel(this, this.rp2040.clock, 6),
          new PWMChannel(this, this.rp2040.clock, 7)
        ];
        this.intRaw = 0;
        this.intEnable = 0;
        this.intForce = 0;
        this.gpioValue = 0;
        this.gpioDirection = 0;
      }
      get intStatus() {
        return this.intRaw & this.intEnable | this.intForce;
      }
      readUint32(offset) {
        if (offset < EN) {
          const channel = Math.floor(offset / 20);
          return this.channels[channel].readRegister(offset % 20);
        }
        switch (offset) {
          case EN:
            return this.channels[7].en << 7 | this.channels[6].en << 6 | this.channels[5].en << 5 | this.channels[4].en << 4 | this.channels[3].en << 3 | this.channels[2].en << 2 | this.channels[1].en << 1 | this.channels[0].en << 0;
          case INTR:
            return this.intRaw;
          case INTE:
            return this.intEnable;
          case INTF:
            return this.intForce;
          case INTS:
            return this.intStatus;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset < EN) {
          const channel = Math.floor(offset / 20);
          return this.channels[channel].writeRegister(offset % 20, value);
        }
        switch (offset) {
          case EN:
            this.channels[7].en = value & 1 << 7;
            this.channels[6].en = value & 1 << 6;
            this.channels[5].en = value & 1 << 5;
            this.channels[4].en = value & 1 << 4;
            this.channels[3].en = value & 1 << 3;
            this.channels[2].en = value & 1 << 2;
            this.channels[1].en = value & 1 << 1;
            this.channels[0].en = value & 1 << 0;
            break;
          case INTR:
            this.intRaw &= ~(value & INT_MASK);
            this.checkInterrupts();
            break;
          case INTE:
            this.intEnable = value & INT_MASK;
            this.checkInterrupts();
            break;
          case INTF:
            this.intForce = value & INT_MASK;
            this.checkInterrupts();
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
      get clockFreq() {
        return this.rp2040.clkSys;
      }
      channelInterrupt(index) {
        this.intRaw |= 1 << index;
        this.checkInterrupts();
        this.rp2040.dma_setDREQ(this.pwm_dreq_base + index);
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.pwm_wrap_irq, !!this.intStatus);
      }
      gpioSet(index, value) {
        const bit = 1 << index;
        const newGpioValue = value ? this.gpioValue | bit : this.gpioValue & ~bit;
        if (this.gpioValue != newGpioValue) {
          this.gpioValue = newGpioValue;
          this.rp2040.gpio[index].checkForUpdates();
        }
      }
      gpioSetDir(index, output) {
        const bit = 1 << index;
        const newGpioDirection = output ? this.gpioDirection | bit : this.gpioDirection & ~bit;
        if (this.gpioDirection != newGpioDirection) {
          this.gpioDirection = newGpioDirection;
          this.rp2040.gpio[index].checkForUpdates();
        }
      }
      gpioRead(index) {
        return this.rp2040.gpio[index].inputValue;
      }
      gpioOnInput(index) {
        if (this.gpioDirection && 1 << index) {
          return;
        }
        for (const channel of this.channels) {
          if (channel.pinB1 === index || channel.pinB2 === index) {
            channel.gpioBChanged();
          }
        }
      }
      reset() {
        this.gpioDirection = 4294967295;
        for (const channel of this.channels) {
          channel.reset();
        }
      }
    };
    exports2.RPPWM = RPPWM;
  }
});

// node_modules/rp2350js/dist/cjs/riscv/rv32c.js
var require_rv32c = __commonJS({
  "node_modules/rp2350js/dist/cjs/riscv/rv32c.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.executeRv32c = executeRv32c;
    var cpu_1 = require_cpu();
    function executeRv32c(cpu, inst) {
      switch (inst & 3) {
        case 0:
          switch (inst >> 13 & 7) {
            case 0:
              caddi4spn(cpu, inst);
              return;
            case 2:
              clw(cpu, inst);
              return;
            case 4:
              zcb_100_00(cpu, inst);
              return;
            case 6:
              csw(cpu, inst);
              return;
          }
          break;
        case 1:
          switch (inst >> 13 & 7) {
            case 0:
              caddi(cpu, inst);
              return;
            case 1:
              cjal(cpu, inst);
              return;
            case 2:
              cli(cpu, inst);
              return;
            case 3:
              parse_011_01(cpu, inst);
              return;
            case 4:
              parse_100_01(cpu, inst);
              return;
            case 5:
              cj(cpu, inst);
              return;
            case 6:
              cbeqz(cpu, inst);
              return;
            case 7:
              cbenz(cpu, inst);
              return;
          }
          break;
        case 2:
          switch (inst >> 13 & 7) {
            case 0:
              cslli(cpu, inst);
              return;
            case 2:
              clwsp(cpu, inst);
              return;
            case 4:
              parse_100_10(cpu, inst);
              return;
            case 5:
              parse_101_10(cpu, inst);
              return;
            case 6:
              cswsp(cpu, inst);
              return;
          }
          break;
      }
      throw new Error(`Unsupported compressed instruction: 0x${inst.toString(16)}`);
    }
    function assert(a) {
    }
    function caddi4spn(cpu, inst) {
      const nzuimm = dec_ciw_imm(inst);
      const rd = dec_rd_short(inst);
      const rs = cpu.registerSet;
      rs.setRegisterU(rd, rs.getRegisterU(2) + nzuimm >>> 0);
    }
    function clw(cpu, inst) {
      const imm = dec_clw_csw_imm(inst);
      const rs1 = dec_rs1_short(inst);
      const rd = dec_rd_short(inst);
      const addr = cpu.registerSet.getRegisterU(rs1) + imm;
      cpu.registerSet.setRegisterU(rd, cpu.chip.readUint32(addr));
    }
    function zcb_100_00(cpu, inst) {
      const base = cpu.registerSet.getRegisterU(dec_rs1_short(inst));
      const sub = inst >>> 10 & 7;
      switch (sub) {
        case 0: {
          const uimm = (inst >>> 5 & 1) << 1 | inst >>> 6 & 1;
          const rd = dec_rd_short(inst);
          cpu.registerSet.setRegister(rd, cpu.chip.readUint8(base + uimm));
          return;
        }
        case 1: {
          const uimm = (inst >>> 5 & 1) << 1;
          const rd = dec_rd_short(inst);
          const half = cpu.chip.readUint16(base + uimm);
          if (inst >>> 6 & 1)
            cpu.registerSet.setRegister(rd, sign_extend(half, 15));
          else
            cpu.registerSet.setRegister(rd, half);
          return;
        }
        case 2: {
          const uimm = (inst >>> 5 & 1) << 1 | inst >>> 6 & 1;
          const rs2 = dec_rs2_short(inst);
          cpu.chip.writeUint8(base + uimm, cpu.registerSet.getRegister(rs2) & 255);
          return;
        }
        case 3: {
          if (inst >>> 6 & 1)
            break;
          const uimm = (inst >>> 5 & 1) << 1;
          const rs2 = dec_rs2_short(inst);
          cpu.chip.writeUint16(base + uimm, cpu.registerSet.getRegister(rs2) & 65535);
          return;
        }
      }
      throw Error(`Unsupported Zcb instruction: 0x${inst.toString(16)}`);
    }
    function csw(cpu, inst) {
      const imm = dec_clw_csw_imm(inst);
      const rs1 = dec_rs1_short(inst);
      const rs2 = dec_rs2_short(inst);
      cpu.chip.writeUint32(cpu.registerSet.getRegisterU(rs1) + imm, cpu.registerSet.getRegister(rs2));
    }
    function cnop() {
    }
    function caddi(cpu, inst) {
      const rd = dec_rd(inst);
      let nzimm = 0;
      nzimm |= (inst & C.CI_MASK_12) >> 7;
      nzimm |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      nzimm = sign_extend(nzimm, 5);
      if (nzimm === 0)
        return;
      const rs = cpu.registerSet;
      rs.setRegisterU(rd, rs.getRegisterU(rd) + nzimm >>> 0);
    }
    function cjal(cpu, inst) {
      (0, cpu_1.checkTraceMagic)(cpu, cpu.pc + 2);
      cpu.registerSet.setRegister(1, cpu.pc + 2);
      cpu.next_pc = cpu.pc + dec_cj_imm(inst);
      cpu.cycles++;
    }
    function cli(cpu, inst) {
      const rd = dec_rd(inst);
      let imm = 0;
      imm |= (inst & C.CI_MASK_12) >> 7;
      imm |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      imm = sign_extend(imm, 5);
      if (rd === 0)
        return;
      cpu.registerSet.setRegister(rd, imm);
    }
    function caddi16sp(cpu, inst) {
      let nzimm = 0;
      nzimm |= (inst & 4096) >> 3;
      nzimm |= (inst & 24) << 4;
      nzimm |= (inst & 32) << 1;
      nzimm |= (inst & 4) << 3;
      nzimm |= (inst & 64) >> 2;
      nzimm = sign_extend(nzimm, 9);
      assert(nzimm !== 0);
      const rs = cpu.registerSet;
      rs.setRegisterU(2, rs.getRegisterU(2) + nzimm >>> 0);
    }
    function clui(cpu, inst) {
      const rd = dec_rd(inst);
      let nzimm = 0;
      nzimm |= (inst & C.CI_MASK_12) << 5;
      nzimm |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) << 10;
      nzimm = sign_extend(nzimm, 17);
      assert(nzimm !== 0);
      if (rd === 0)
        return;
      cpu.registerSet.setRegisterU(rd, nzimm);
    }
    function csrli(cpu, inst) {
      let shamt = 0;
      shamt |= (inst & C.CI_MASK_12) >> 7;
      assert(shamt === 0);
      shamt |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      assert(shamt !== 0);
      const rd = dec_rs1_short(inst);
      cpu.registerSet.setRegister(rd, cpu.registerSet.getRegister(rd) >>> shamt);
    }
    function csrai(cpu, inst) {
      let shamt = 0;
      shamt |= (inst & C.CI_MASK_12) >> 7;
      assert(shamt === 0);
      shamt |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      assert(shamt !== 0);
      const rd = dec_rs1_short(inst);
      cpu.registerSet.setRegister(rd, cpu.registerSet.getRegister(rd) >> shamt);
    }
    function candi(cpu, inst) {
      const rd = dec_rs1_short(inst);
      let imm = 0;
      imm |= (inst & C.CI_MASK_12) >> 7;
      imm |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      imm = sign_extend(imm, 5);
      cpu.registerSet.setRegister(rd, cpu.registerSet.getRegister(rd) & imm);
    }
    function csub(cpu, inst) {
      const rd = dec_rs1_short(inst);
      const rs2 = dec_rs2_short(inst);
      const rs = cpu.registerSet;
      rs.setRegister(rd, rs.getRegister(rd) - rs.getRegister(rs2));
    }
    function cxor(cpu, inst) {
      const rd = dec_rs1_short(inst);
      const rs2 = dec_rs2_short(inst);
      const rs = cpu.registerSet;
      rs.setRegister(rd, rs.getRegister(rd) ^ rs.getRegister(rs2));
    }
    function cor(cpu, inst) {
      const rd = dec_rs1_short(inst);
      const rs2 = dec_rs2_short(inst);
      const rs = cpu.registerSet;
      rs.setRegister(rd, rs.getRegister(rd) | rs.getRegister(rs2));
    }
    function cand(cpu, inst) {
      const rd = dec_rs1_short(inst);
      const rs2 = dec_rs2_short(inst);
      const rs = cpu.registerSet;
      rs.setRegister(rd, rs.getRegister(rd) & rs.getRegister(rs2));
    }
    function cj(cpu, inst) {
      (0, cpu_1.checkTraceMagic)(cpu, cpu.pc + 2);
      cpu.next_pc = cpu.pc + dec_cj_imm(inst);
      cpu.cycles++;
    }
    function cbeqz(cpu, inst) {
      const offset = dec_branch_imm(inst);
      const rs1 = dec_rs1_short(inst);
      const taken = cpu.registerSet.getRegister(rs1) === 0;
      if (taken)
        cpu.next_pc = cpu.pc + offset;
      cpu.h3_branch_cycles(taken);
    }
    function cbenz(cpu, inst) {
      const offset = dec_branch_imm(inst);
      const rs1 = dec_rs1_short(inst);
      const taken = cpu.registerSet.getRegister(rs1) !== 0;
      if (taken)
        cpu.next_pc = cpu.pc + offset;
      cpu.h3_branch_cycles(taken);
    }
    function cslli(cpu, inst) {
      let shamt = 0;
      shamt |= (inst & C.CI_MASK_12) >> 7;
      assert(shamt === 0);
      shamt |= (inst & (C.CI_MASK_6_4 | C.CI_MASK_3_2)) >> 2;
      assert(shamt !== 0);
      const rd = dec_rd(inst);
      if (rd === 0)
        return;
      cpu.registerSet.setRegisterU(rd, cpu.registerSet.getRegisterU(rd) << shamt);
    }
    function clwsp(cpu, inst) {
      let offset = 0;
      offset |= (inst & C.CI_MASK_12) >> 7;
      offset |= (inst & C.CI_MASK_6_4) >> 2;
      offset |= (inst & C.CI_MASK_3_2) << 4;
      const rd = dec_rd(inst);
      assert(rd !== 0);
      const addr = cpu.registerSet.getRegisterU(2) + offset;
      cpu.registerSet.setRegisterU(rd, cpu.chip.readUint32(addr));
    }
    function cjr(cpu, inst) {
      const rs1 = dec_rs1(inst);
      assert(rs1 !== 0);
      cpu.next_pc = cpu.registerSet.getRegister(rs1);
      cpu.cycles++;
    }
    function cmv(cpu, inst) {
      const rs2 = dec_rs2(inst);
      assert(rs2 !== 0);
      const rd = dec_rd(inst);
      if (rd === 0)
        return;
      cpu.registerSet.setRegister(rd, cpu.registerSet.getRegister(rs2));
    }
    function cebreak(cpu) {
      cpu.trapEntry(3, true);
    }
    function cjalr(cpu, inst) {
      const rs1 = dec_rs1(inst);
      assert(rs1 !== 0);
      cpu.registerSet.setRegister(1, cpu.pc + 2);
      cpu.next_pc = cpu.registerSet.getRegister(rs1);
      cpu.cycles++;
    }
    function cadd(cpu, inst) {
      const rs2 = dec_rs2(inst);
      assert(rs2 !== 0);
      const rd = dec_rd(inst);
      if (rd === 0)
        return;
      const rs = cpu.registerSet;
      rs.setRegister(rd, rs.getRegister(rd) + rs.getRegister(rs2));
    }
    function cswsp(cpu, inst) {
      const offset = dec_css_imm(inst);
      const rs2 = dec_rs2(inst);
      const addr = cpu.registerSet.getRegisterU(2) + offset;
      cpu.chip.writeUint32(addr, cpu.registerSet.getRegister(rs2));
    }
    function parse_011_01(cpu, inst) {
      const rd = dec_rd(inst);
      if (rd == 2)
        caddi16sp(cpu, inst);
      else
        clui(cpu, inst);
    }
    function parse_100_01(cpu, inst) {
      const cb_funct2 = dec_cb_funct2(inst);
      const cs_funct6_3_funct2 = (dec_cs_funct6(inst) >>> 2 & 1) << 2 | dec_cs_funct2(inst);
      switch (cb_funct2) {
        case 0:
          csrli(cpu, inst);
          return;
        case 1:
          csrai(cpu, inst);
          return;
        case 2:
          candi(cpu, inst);
          return;
        case 3:
          switch (cs_funct6_3_funct2) {
            case 0:
              csub(cpu, inst);
              return;
            case 1:
              cxor(cpu, inst);
              return;
            case 2:
              cor(cpu, inst);
              return;
            case 3:
              cand(cpu, inst);
              return;
            case 6: {
              const rd = dec_rs1_short(inst);
              const rs2 = dec_rs2_short(inst);
              const rs = cpu.registerSet;
              rs.setRegister(rd, rs.getRegister(rd) * rs.getRegister(rs2) & 4294967295);
              return;
            }
            case 7: {
              const rd = dec_rs1_short(inst);
              const rs = cpu.registerSet;
              switch (inst >>> 2 & 7) {
                case 0:
                  rs.setRegister(rd, rs.getRegister(rd) & 255);
                  return;
                case 1:
                  rs.setRegister(rd, sign_extend(rs.getRegisterU(rd) & 255, 7));
                  return;
                case 2:
                  rs.setRegister(rd, rs.getRegisterU(rd) & 65535);
                  return;
                case 3:
                  rs.setRegister(rd, sign_extend(rs.getRegisterU(rd) & 65535, 15));
                  return;
                case 5:
                  rs.setRegister(rd, ~rs.getRegister(rd));
                  return;
              }
              return;
            }
          }
      }
      throw Error(`Unknown compressed instruction: 0x${inst.toString(16)}`);
    }
    function parse_100_10(cpu, inst) {
      const cr_funct4 = dec_cr_funct4(inst);
      const rs1 = dec_rs1(inst);
      const rs2 = dec_rs2(inst);
      if (cr_funct4 == 8) {
        if (rs2 == 0)
          cjr(cpu, inst);
        else
          cmv(cpu, inst);
      } else if (cr_funct4 == 9) {
        if (rs1 == 0 && rs2 == 0)
          cebreak(cpu);
        else if (rs2 == 0)
          cjalr(cpu, inst);
        else
          cadd(cpu, inst);
      } else
        cnop();
    }
    var xreg_list = [
      [],
      [],
      [],
      [],
      [1],
      [8, 1],
      [9, 8, 1],
      [18, 9, 8, 1],
      [19, 18, 9, 8, 1],
      [20, 19, 18, 9, 8, 1],
      [21, 20, 19, 18, 9, 8, 1],
      [22, 21, 20, 19, 18, 9, 8, 1],
      [23, 22, 21, 20, 19, 18, 9, 8, 1],
      [24, 23, 22, 21, 20, 19, 18, 9, 8, 1],
      [25, 24, 23, 22, 21, 20, 19, 18, 9, 8, 1],
      [27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 9, 8, 1]
    ];
    var stack_adj_base = [0, 0, 0, 0, 16, 16, 16, 16, 32, 32, 32, 32, 48, 48, 48, 64];
    function parse_101_10(cpu, inst) {
      switch (inst & 65283) {
        case 47106: {
          const rlist = (inst & 240) >>> 4;
          const spimm = (inst & 12) << 2;
          const stack_adj = stack_adj_base[rlist] + spimm;
          const sp = cpu.registerSet.getRegisterU(2);
          let addr = sp - 4;
          for (let reg of xreg_list[rlist]) {
            cpu.chip.writeUint32(addr, cpu.registerSet.getRegisterU(reg));
            addr -= 4;
            cpu.cycles++;
          }
          cpu.registerSet.setRegisterU(2, sp - stack_adj);
          return;
        }
        case 47618: {
          const rlist = (inst & 240) >>> 4;
          const spimm = (inst & 12) << 2;
          const stack_adj = stack_adj_base[rlist] + spimm;
          const sp = cpu.registerSet.getRegisterU(2);
          let addr = sp + stack_adj - 4;
          for (let reg of xreg_list[rlist]) {
            cpu.registerSet.setRegisterU(reg, cpu.chip.readUint32(addr));
            addr -= 4;
            cpu.cycles++;
          }
          cpu.registerSet.setRegisterU(2, sp + stack_adj);
          return;
        }
        case 48130: {
          const rlist = (inst & 240) >>> 4;
          const spimm = (inst & 12) << 2;
          const stack_adj = stack_adj_base[rlist] + spimm;
          const sp = cpu.registerSet.getRegisterU(2);
          let addr = sp + stack_adj - 4;
          for (let reg of xreg_list[rlist]) {
            cpu.registerSet.setRegisterU(reg, cpu.chip.readUint32(addr));
            addr -= 4;
            cpu.cycles++;
          }
          cpu.registerSet.setRegisterU(2, sp + stack_adj);
          cpu.registerSet.setRegister(10, 0);
          cpu.next_pc = cpu.registerSet.getRegister(1);
          cpu.cycles++;
          return;
        }
        case 48642: {
          const rlist = (inst & 240) >>> 4;
          const spimm = (inst & 12) << 2;
          const stack_adj = stack_adj_base[rlist] + spimm;
          const sp = cpu.registerSet.getRegisterU(2);
          let addr = sp + stack_adj - 4;
          for (let reg of xreg_list[rlist]) {
            cpu.registerSet.setRegisterU(reg, cpu.chip.readUint32(addr));
            addr -= 4;
            cpu.cycles++;
          }
          cpu.registerSet.setRegisterU(2, sp + stack_adj);
          cpu.next_pc = cpu.registerSet.getRegister(1);
          cpu.cycles++;
          return;
        }
      }
      switch (inst & 64611) {
        case 44066: {
          const r1s = 8 + (inst >>> 7 & 1);
          const r2s = 8 + (inst >>> 2 & 1);
          const rs = cpu.registerSet;
          rs.setRegister(r1s, rs.getRegister(10));
          rs.setRegister(r2s, rs.getRegister(11));
          return;
        }
        case 44130: {
          const r1s = 8 + (inst >>> 7 & 1);
          const r2s = 8 + (inst >>> 2 & 1);
          const rs = cpu.registerSet;
          rs.setRegister(10, rs.getRegister(r1s));
          rs.setRegister(11, rs.getRegister(r2s));
          return;
        }
      }
      throw new Error(`Unsupported instruction: 0x${inst.toString(16)}`);
    }
    var C;
    (function(C2) {
      C2[C2["C_RD"] = 3968] = "C_RD";
      C2[C2["C_RS1"] = 3968] = "C_RS1";
      C2[C2["C_RS2"] = 124] = "C_RS2";
      C2[C2["C_RD_S"] = 28] = "C_RD_S";
      C2[C2["C_RS1_S"] = 896] = "C_RS1_S";
      C2[C2["C_RS2_S"] = 28] = "C_RS2_S";
      C2[C2["CR_FUNCT4"] = 61440] = "CR_FUNCT4";
      C2[C2["CI_MASK_12"] = 4096] = "CI_MASK_12";
      C2[C2["CI_MASK_6_4"] = 112] = "CI_MASK_6_4";
      C2[C2["CI_MASK_3_2"] = 12] = "CI_MASK_3_2";
      C2[C2["CSS_IMM_5_2"] = 7680] = "CSS_IMM_5_2";
      C2[C2["CSS_IMM_7_6"] = 384] = "CSS_IMM_7_6";
      C2[C2["CIW_IMM_5_4"] = 6144] = "CIW_IMM_5_4";
      C2[C2["CIW_IMM_9_6"] = 1920] = "CIW_IMM_9_6";
      C2[C2["CIW_IMM_2"] = 64] = "CIW_IMM_2";
      C2[C2["CIW_IMM_3"] = 32] = "CIW_IMM_3";
      C2[C2["CLWSW_IMM_5_3"] = 7168] = "CLWSW_IMM_5_3";
      C2[C2["CLWSW_IMM_2"] = 64] = "CLWSW_IMM_2";
      C2[C2["CLWSW_IMM_6"] = 32] = "CLWSW_IMM_6";
      C2[C2["CS_FUNCT6"] = 64512] = "CS_FUNCT6";
      C2[C2["CS_FUNCT2"] = 96] = "CS_FUNCT2";
      C2[C2["CB_FUNCT2"] = 3072] = "CB_FUNCT2";
      C2[C2["CB_OFFSET_8"] = 4096] = "CB_OFFSET_8";
      C2[C2["CB_OFFSET_4_3"] = 3072] = "CB_OFFSET_4_3";
      C2[C2["CB_OFFSET_7_6"] = 96] = "CB_OFFSET_7_6";
      C2[C2["CB_OFFSET_2_1"] = 24] = "CB_OFFSET_2_1";
      C2[C2["CB_OFFSET_5"] = 4] = "CB_OFFSET_5";
      C2[C2["CJ_OFFSET_11"] = 4096] = "CJ_OFFSET_11";
      C2[C2["CJ_OFFSET_4"] = 2048] = "CJ_OFFSET_4";
      C2[C2["CJ_OFFSET_9_8"] = 1536] = "CJ_OFFSET_9_8";
      C2[C2["CJ_OFFSET_10"] = 256] = "CJ_OFFSET_10";
      C2[C2["CJ_OFFSET_6"] = 128] = "CJ_OFFSET_6";
      C2[C2["CJ_OFFSET_7"] = 64] = "CJ_OFFSET_7";
      C2[C2["CJ_OFFSET_3_1"] = 56] = "CJ_OFFSET_3_1";
      C2[C2["CJ_OFFSET_5"] = 4] = "CJ_OFFSET_5";
    })(C || (C = {}));
    function dec_rd(inst) {
      return (inst & C.C_RD) >> 7;
    }
    function dec_rs1(inst) {
      return (inst & C.C_RS1) >> 7;
    }
    function dec_rs2(inst) {
      return (inst & C.C_RS2) >> 2;
    }
    function dec_rd_short(inst) {
      return (inst & C.C_RD_S) >> 2 | 8;
    }
    function dec_rs1_short(inst) {
      return (inst & C.C_RS1_S) >> 7 | 8;
    }
    function dec_rs2_short(inst) {
      return (inst & C.C_RS2_S) >> 2 | 8;
    }
    function sign_extend(x, sign_position) {
      let sign = x >> sign_position & 1;
      for (let i = sign_position + 1; i < 32; ++i)
        x |= sign << i;
      return x;
    }
    function dec_cr_funct4(inst) {
      return (inst & C.CR_FUNCT4) >> 12;
    }
    function dec_css_imm(inst) {
      let imm = 0;
      imm |= (inst & C.CSS_IMM_7_6) >> 1;
      imm |= (inst & C.CSS_IMM_5_2) >> 7;
      return imm;
    }
    function dec_ciw_imm(inst) {
      let imm = 0;
      imm |= (inst & C.CIW_IMM_9_6) >> 1;
      imm |= (inst & C.CIW_IMM_5_4) >> 7;
      imm |= (inst & C.CIW_IMM_3) >> 2;
      imm |= (inst & C.CIW_IMM_2) >> 4;
      assert(imm != 0);
      return imm;
    }
    function dec_clw_csw_imm(inst) {
      let imm = 0;
      imm |= (inst & C.CLWSW_IMM_6) << 1;
      imm |= (inst & C.CLWSW_IMM_5_3) >> 7;
      imm |= (inst & C.CLWSW_IMM_2) >> 4;
      return imm;
    }
    function dec_cs_funct6(inst) {
      return (inst & C.CS_FUNCT6) >> 10;
    }
    function dec_cs_funct2(inst) {
      return (inst & C.CS_FUNCT2) >> 5;
    }
    function dec_cb_funct2(inst) {
      return (inst & C.CB_FUNCT2) >> 10;
    }
    function dec_branch_imm(inst) {
      let imm = 0;
      imm |= (inst & C.CB_OFFSET_8) >> 4;
      imm |= (inst & C.CB_OFFSET_7_6) << 1;
      imm |= (inst & C.CB_OFFSET_5) << 3;
      imm |= (inst & C.CB_OFFSET_4_3) >> 7;
      imm |= (inst & C.CB_OFFSET_2_1) >> 2;
      imm = sign_extend(imm, 8);
      return imm;
    }
    function dec_cj_imm(inst) {
      let imm = 0;
      imm |= (inst & C.CJ_OFFSET_11) >> 1;
      imm |= (inst & C.CJ_OFFSET_10) << 2;
      imm |= (inst & C.CJ_OFFSET_9_8) >> 1;
      imm |= (inst & C.CJ_OFFSET_7) << 1;
      imm |= (inst & C.CJ_OFFSET_6) >> 1;
      imm |= (inst & C.CJ_OFFSET_5) << 3;
      imm |= (inst & C.CJ_OFFSET_4) >> 7;
      imm |= (inst & C.CJ_OFFSET_3_1) >> 2;
      imm = sign_extend(imm, 11);
      return imm;
    }
  }
});

// node_modules/rp2350js/dist/cjs/riscv/cpu.js
var require_cpu = __commonJS({
  "node_modules/rp2350js/dist/cjs/riscv/cpu.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RegisterSet = exports2.CPU = exports2.RISCV_RESET_VECTOR = void 0;
    exports2.checkTraceMagic = checkTraceMagic;
    var rv32c_1 = require_rv32c();
    var rd = (i) => i >>> 7 & 31;
    var func3 = (i) => i >>> 12 & 7;
    var rs1 = (i) => i >>> 15 & 31;
    var rs2 = (i) => i >>> 20 & 31;
    var func7 = (i) => i >>> 25 & 127;
    var shamt = (i) => i >>> 20 & 31;
    var imm_i = (i) => i >> 20;
    var immU_i = (i) => i >>> 20 & 4095;
    var imm_s = (i) => i >> 25 << 5 | i >>> 7 & 31;
    var imm_b = (i) => i >> 31 << 12 | (i >>> 7 & 1) << 11 | (i >>> 25 & 63) << 5 | (i >>> 8 & 15) << 1;
    var imm_u = (i) => i & 4294963200;
    var imm_j = (i) => i >> 31 << 20 | (i >>> 12 & 255) << 12 | (i >>> 20 & 1) << 11 | (i >>> 21 & 1023) << 1;
    var ExecutionMode;
    (function(ExecutionMode2) {
      ExecutionMode2[ExecutionMode2["Mode_Machine"] = 0] = "Mode_Machine";
      ExecutionMode2[ExecutionMode2["Mode_User"] = 1] = "Mode_User";
    })(ExecutionMode || (ExecutionMode = {}));
    exports2.RISCV_RESET_VECTOR = 32252;
    var EICAND = class {
      constructor(irq_number, priority) {
        this.irq_number = irq_number;
        this.priority = priority;
      }
    };
    var CPU = class {
      invalidateLrReservation(addr) {
        if (this.lr_addr === (addr & ~15))
          this.lr_addr = -1;
      }
      // h3.unblock (SEV). RP2350 cross-wires each core's unblock output to the
      // other core AND loops it back to the sender (datasheet section 3.4), and
      // the signal is sticky: it ends an h3.block sleep, or arms the core's next
      // h3.block to fall through. It does NOT end a wfi sleep (only interrupts
      // do), but still latches for the next h3.block.
      fireSEV() {
        for (const core of [this, this.otherCore]) {
          if (core.waiting && core.waitingOnBlock) {
            core.waiting = false;
          } else {
            core.eventRegistered = true;
          }
        }
      }
      constructor(chip, coreLabel, mhartid) {
        this.chip = chip;
        this.coreLabel = coreLabel;
        this.mhartid = mhartid;
        this.waiting = false;
        this.waitingOnBlock = false;
        this.eventRegistered = false;
        this.registerSet = new RegisterSet(32);
        this.csrs = new Uint32Array(4096);
        this.pc = 0;
        this.next_pc = 0;
        this.cycles = 0;
        this.currentMode = ExecutionMode.Mode_Machine;
        this.interruptsUpdated = false;
        this.meiea = new Array(512);
        this.meipa = new Array(512);
        this.meifa = new Array(512);
        this.meipra = new Array(512);
        this.meicand = new Array();
        this.did_just_jump = false;
        this.lr_addr = -1;
        this.inst_length = 0;
        this.btb = -1;
        this.reset();
      }
      get PC() {
        return this.pc;
      }
      set PC(value) {
        this.pc = value;
      }
      get coreIndex() {
        return this.mhartid;
      }
      get logger() {
        return this.chip.logger;
      }
      reset() {
        this.pc = exports2.RISCV_RESET_VECTOR;
        this.waiting = false;
        this.waitingOnBlock = false;
        this.eventRegistered = false;
        this.meiea.fill(0);
        this.meipa.fill(0);
        this.meifa.fill(0);
        this.meipra.fill(0);
        this.meicand = new Array();
        this.interruptsUpdated = false;
        this.csrs.fill(0);
        this.csrs[768] = 3 << 11;
        this.csrs[769] = 1083183365;
        this.csrs[773] = 2096896;
        this.csrs[800] = 257;
        this.csrs[3044] = 1 << 31 >>> 0;
        this.csrs[3045] = 1 << 15;
        this.csrs[3857] = 9 << 7 | 19;
        this.csrs[3858] = 27;
        this.csrs[3859] = 2264682047;
      }
      fetchInstruction() {
        const pc = this.pc;
        if (pc & 3) {
          const inst = this.chip.readUint16(pc);
          if ((inst & 3) != 3) {
            if (inst == 0) {
              throw Error(`Illegal 16 bit instruction 0 at 0x${pc.toString(16)}`);
            }
            (0, rv32c_1.executeRv32c)(this, inst);
            this.inst_length = 2;
            return 0;
          }
          const full = (inst | this.chip.readUint16(pc + 2) << 16) >>> 0;
          if (this.did_just_jump)
            this.cycles++;
          this.inst_length = 4;
          return full;
        }
        const word = this.chip.readUint32(pc) >>> 0;
        if ((word & 3) != 3) {
          const inst = word & 65535;
          if (inst == 0) {
            throw Error(`Illegal 16 bit instruction 0 at 0x${pc.toString(16)}`);
          }
          (0, rv32c_1.executeRv32c)(this, inst);
          this.inst_length = 2;
          return 0;
        }
        this.inst_length = 4;
        return word;
      }
      printDisassembly() {
        let pc = this.pc;
        if (this.chip.disassembly) {
          const search = (this.pc.toString(16) + ":").replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&");
          const re = new RegExp(search + "(.*)");
          const res = re.exec(this.chip.disassembly);
          const dis = res == null ? "?" : res[1];
          this.logger.info(this.coreLabel, `PC 0x${this.pc.toString(16)} - ${dis}`);
        } else {
          this.logger.info(this.coreLabel, `PC 0x${this.pc.toString(16)}`);
        }
      }
      executeInstruction() {
        const before = this.cycles;
        this.checkForInterrupts();
        if (this.waiting) {
          this.cycles++;
          return this.cycles - before;
        }
        const instruction = this.fetchInstruction();
        try {
          this.step(instruction);
        } catch (e) {
          this.printDisassembly();
          throw e;
        }
        this.cycles++;
        return this.cycles - before;
      }
      step(instruction) {
        if (instruction !== 0) {
          switch (instruction & 127) {
            case 3:
              executeLoad(instruction, this);
              break;
            // LOAD
            case 15:
              executeMiscMem(instruction, this);
              break;
            // MISC-MEM
            case 19:
              executeOpImm(instruction, this);
              break;
            // OP-IMM
            case 23:
              executeAuipc(instruction, this);
              break;
            // AUIPC
            case 35:
              executeStore(instruction, this);
              break;
            // STORE
            case 47:
              executeAmo(instruction, this);
              break;
            // AMO
            case 51:
              executeOp(instruction, this);
              break;
            // OP
            case 55:
              executeLui(instruction, this);
              break;
            // LUI
            case 99:
              executeBranch(instruction, this);
              break;
            // BRANCH
            case 103:
              executeJalr(instruction, this);
              break;
            // JALR
            case 111:
              executeJal(instruction, this);
              break;
            // JAL
            case 115:
              executeSystem(instruction, this);
              break;
            // SYSTEM
            case 11:
              executeCustom0(instruction, this);
              break;
            // CUSTOM0
            default:
              throw Error(`Invalid instruction: 0x${instruction.toString(16)} at 0x${this.pc.toString(16)}, opcode 0x${(instruction & 127).toString(16)}`);
          }
        }
        if (this.next_pc != 0) {
          this.pc = this.next_pc;
          this.next_pc = 0;
          this.did_just_jump = true;
        } else {
          this.pc += this.inst_length;
          this.did_just_jump = false;
        }
      }
      setInterruptEnabled(irq, value) {
        if (value && !this.meiea[irq] && this.meipa[irq]) {
          this.meiea[irq] = 1;
          this.meipa[irq] = 0;
          this.setInterrupt(irq, true);
        } else if (!value && this.meiea[irq] && this.meipa[irq]) {
          this.setInterrupt(irq, false);
          this.meipa[irq] = 1;
        }
        this.meiea[irq] = +value;
      }
      setInterrupt(irq, value) {
        if (value && !this.meipa[irq]) {
          this.meipa[irq] = 1;
          if (this.meiea[irq]) {
            this.meicand.push(new EICAND(irq, this.meipra[irq]));
            this.meicand.sort((a, b) => (b.priority - a.priority << 9) + (a.irq_number - b.irq_number));
            this.updateMEINEXT();
            this.interruptsUpdated = true;
          }
        } else if (!value && this.meipa[irq]) {
          this.meipa[irq] = 0;
          this.meicand = this.meicand.filter((icand) => icand.irq_number != irq);
          this.updateMEINEXT();
        }
      }
      updateMEINEXT() {
        const meicontext_ppreempt = this.csrs[3045] >>> 24 & 15;
        if (this.meicand.length > 0 && this.meicand[0].priority >= meicontext_ppreempt) {
          this.csrs[3044] = this.meicand[0].irq_number << 2;
          this.csrs[836] |= 1 << 11;
        } else {
          this.csrs[3044] = 1 << 31 >>> 0;
          this.csrs[836] &= ~(1 << 11);
        }
      }
      updateMEICONTEXT_update() {
        let meicontext = this.csrs[3045];
        const meinext = this.csrs[3044] >>> 0;
        const noirq = meinext >> 31;
        meicontext &= ~(1 << 15 | 511 << 4 | 31 << 16);
        meicontext |= noirq << 15;
        if (!noirq) {
          const current_irq = meinext >>> 2 & 511;
          meicontext |= current_irq << 4;
          meicontext |= this.meipra[current_irq] + 1 << 16;
        } else {
          meicontext |= 16 << 16;
        }
        this.csrs[3045] = meicontext;
      }
      updateMEICONTEXT_priority_save() {
        let meicontext = this.csrs[3045];
        meicontext &= 65521;
        meicontext |= (this.csrs[3045] >>> 16 & 15) << 24;
        meicontext |= (this.csrs[3045] >>> 24 & 15) << 28;
        const meinext = this.csrs[3044] >>> 0;
        if (!(meinext >> 31)) {
          const current_irq = meinext >>> 2 & 511;
          meicontext |= this.meipra[current_irq] + 1 << 16;
        } else {
          meicontext |= 16 << 16;
        }
        meicontext |= 1;
        this.csrs[3045] = meicontext;
      }
      updateMEICONTEXT_priority_restore() {
        let meicontext = this.csrs[3045];
        if (!(meicontext & 1))
          return;
        meicontext &= 32766;
        meicontext |= this.csrs[3045] >>> 28 << 24;
        meicontext |= (this.csrs[3045] >>> 24 & 15) << 16;
        this.csrs[3045] = meicontext;
      }
      /** wfi/h3.block wake condition: an enabled external interrupt at or above
       * the current preemption level, regardless of MSTATUS.MIE. */
      wakingInterruptPending() {
        if (!(this.csrs[772] & 2048))
          return false;
        const meinext = this.csrs[3044] >>> 0;
        const meinext_noirq = meinext >> 31;
        const meinext_irq_number = meinext >>> 2 & 511;
        const meinext_irq_prio = this.meipra[meinext_irq_number];
        const meicontext_preempt = this.csrs[3045] >>> 16 & 31;
        return !meinext_noirq && meinext_irq_prio >= meicontext_preempt;
      }
      // Called between instructions only (mepc must be the next instruction; a
      // trap from inside step() would also have its target clobbered by the
      // post-step PC update). wfi/h3.block instead fall through on a pending
      // interrupt and leave the trap to the next checkForInterrupts(), which per
      // the RISC-V priv spec is exactly "the interrupt trap will be taken on the
      // following instruction".
      resolveWakingInterrupt() {
        if (!this.wakingInterruptPending())
          return false;
        if (this.csrs[768] & 8) {
          this.updateMEICONTEXT_priority_save();
          this.trapEntry((1 << 31 | 11) >>> 0);
        }
        this.waiting = false;
        return true;
      }
      checkForInterrupts() {
        if (!this.interruptsUpdated)
          return;
        this.interruptsUpdated = false;
        this.resolveWakingInterrupt();
      }
      trapEntry(mcause, fromStep = false) {
        if (mcause != (1 << 31 | 11) >>> 0)
          this.csrs[3045] &= ~1;
        this.setCSR(833, this.pc, 0);
        this.setCSR(834, mcause, 0);
        let mstatus = this.getCSR(768, 0);
        mstatus &= ~128;
        mstatus |= mstatus << 4 & 128;
        mstatus &= ~(1 << 3);
        this.setCSR(768, mstatus, 0);
        const mtvec = this.getCSR(773, 0);
        let target;
        if (mcause >> 31 && mtvec & 1) {
          target = mtvec & ~3 | (mcause & 15) << 2;
        } else {
          target = mtvec & ~3;
        }
        if (fromStep) {
          this.next_pc = target;
        } else {
          this.pc = target;
          this.next_pc = 0;
        }
        this.cycles += 2;
      }
      h3_branch_cycles(taken) {
        const from_pc = this.pc;
        const to_pc = this.next_pc;
        const jumped_back = to_pc < from_pc;
        if (from_pc === this.btb) {
          if (taken && jumped_back)
            return;
          this.btb = -1;
          this.cycles++;
          return;
        }
        if (taken) {
          this.cycles++;
          if (jumped_back)
            this.btb = from_pc;
        }
      }
      setCSR(csr, value, raw_write) {
        value >>>= 0;
        raw_write >>>= 0;
        switch (csr) {
          case 768:
            if (value & ~this.csrs[csr] & 8)
              this.interruptsUpdated = true;
          // MSTATUS.MIE has been set
          case 773:
            this.csrs[csr] = value;
            return;
          case 772:
            if (value & ~this.csrs[csr])
              this.interruptsUpdated = true;
            this.csrs[csr] = value;
            return;
          case 769:
          case 778:
          case 784:
          case 794:
          case 803:
          case 804:
          case 805:
          case 806:
          case 807:
          case 808:
          case 809:
          case 810:
          case 811:
          case 812:
          case 813:
          case 814:
          case 815:
          case 816:
          case 817:
          case 818:
          case 819:
          case 820:
          case 821:
          case 822:
          case 823:
          case 824:
          case 825:
          case 826:
          case 827:
          case 828:
          case 829:
          case 830:
          case 831:
          case 835:
          case 952:
          case 953:
          case 954:
          case 955:
          case 956:
          case 957:
          case 958:
          case 959:
            return;
          case 832:
          case 833:
          case 834:
            this.csrs[csr] = value;
            return;
          //TODO
          case 3040: {
            let state = value >>> 16;
            for (let irq = (raw_write & 31) * 16; irq < (raw_write & 31) * 16 + 16; irq++) {
              this.setInterruptEnabled(irq, !!(state & 1));
              state >>= 1;
            }
            return;
          }
          case 3041:
            return;
          // MEIPA
          case 3042: {
            let state = value >>> 16;
            for (let irq = (raw_write & 31) * 16; irq < (raw_write & 31) * 16 + 16; irq++) {
              const forced = state & 1;
              this.meifa[irq] = forced;
              if (forced)
                this.setInterrupt(irq, true);
              else if (irq >= 46)
                this.setInterrupt(irq, false);
              state >>= 1;
            }
            return;
          }
          case 3043: {
            let state = value >>> 16;
            for (let irq = (raw_write & 31) * 4; irq < (raw_write & 31) * 4 + 4; irq++) {
              this.meipra[irq] = state & 15;
              if (this.meipa[irq]) {
                this.setInterrupt(irq, false);
                this.setInterrupt(irq, true);
              }
              state >>= 4;
            }
            return;
          }
          case 3044: {
            if (value & 1) {
              this.updateMEICONTEXT_update();
              this.updateMEINEXT();
              this.interruptsUpdated = true;
            }
            return;
          }
          case 3045:
            this.csrs[csr] = value;
            this.updateMEINEXT();
            this.interruptsUpdated = true;
            return;
          //TODO
          case 3072:
          case 3074:
          case 3200:
          case 3202:
          case 3857:
          case 3858:
          case 3859:
          case 3860:
            return;
        }
        this.logger.info(this.coreLabel, `Unknown CSR set: 0x${value.toString(16)} => 0x${csr.toString(16)}`);
        this.csrs[csr] = value;
      }
      getCSR(csr, raw_write) {
        raw_write >>>= 0;
        switch (csr) {
          case 3860:
            return this.mhartid;
          case 768:
          // MSTATUS
          case 769:
          case 770:
          case 771:
          case 772:
          // MIE
          case 773:
          // MTVEC
          case 832:
          // MSCRATCH
          case 833:
          case 834:
          case 835:
          case 836:
          case 3056:
            return this.csrs[csr];
          case 3040:
            return this.meiea.slice((raw_write & 31) * 16, (raw_write & 31) * 16 + 16).reduceRight((acc, val) => acc << 1 | val, 0) << 16 >>> 0;
          case 3041:
            return this.meipa.slice((raw_write & 31) * 16, (raw_write & 31) * 16 + 16).reduceRight((acc, val) => acc << 1 | val, 0) << 16 >>> 0;
          case 3042:
            return this.meifa.slice((raw_write & 31) * 16, (raw_write & 31) * 16 + 16).reduceRight((acc, val) => acc << 1 | val, 0) << 16 >>> 0;
          case 3043:
            return this.meipra.slice((raw_write & 31) * 4, (raw_write & 31) * 4 + 4).reduceRight((acc, val) => acc << 4 | val, 0) << 16 >>> 0;
          case 3044:
            const meinext = this.csrs[csr] >>> 0;
            if (!(meinext >> 31)) {
              const irq = meinext >> 2 & 511;
              const old_forced = this.meifa[irq];
              this.meifa[irq] = 0;
              if (irq >= 46 && old_forced)
                this.setInterrupt(irq, false);
            }
            return meinext;
          case 3045:
            let meicontext = this.csrs[3045];
            if (raw_write & 2) {
              meicontext &= ~14;
              meicontext |= (this.csrs[772] >>> 7 & 1) << 3;
              meicontext |= (this.csrs[772] >>> 3 & 1) << 2;
              this.csrs[772] &= ~136;
            } else {
              if (raw_write & 8)
                this.csrs[772] |= 1 << 7;
              if (raw_write & 4)
                this.csrs[772] |= 1 << 3;
            }
            return meicontext;
        }
        this.logger.info(this.coreLabel, `Unknown CSR get: 0x${csr.toString(16)}`);
        return this.csrs[csr];
      }
    };
    exports2.CPU = CPU;
    function umulh(a, b) {
      const aL = a & 65535, aH = a >>> 16, bL = b & 65535, bH = b >>> 16;
      const ll = aL * bL;
      const lh = aL * bH;
      const hl = aH * bL;
      const hh = aH * bH;
      const cross = (ll >>> 16) + (lh & 65535) + (hl & 65535);
      return hh + (lh >>> 16) + (hl >>> 16) + (cross >>> 16) >>> 0;
    }
    function signExtend8(value) {
      return value << 24 >> 24;
    }
    function signExtend16(value) {
      return value << 16 >> 16;
    }
    var RegisterSet = class {
      constructor(numRegisters) {
        this.regs = new Int32Array(numRegisters);
      }
      getRegister(index) {
        return this.regs[index];
      }
      getRegisterU(index) {
        return this.regs[index] >>> 0;
      }
      setRegister(index, value) {
        if (index !== 0)
          this.regs[index] = value;
      }
      setRegisterU(index, value) {
        if (index !== 0)
          this.regs[index] = value;
      }
    };
    exports2.RegisterSet = RegisterSet;
    function executeLoad(inst, cpu) {
      const r = rd(inst), s1 = rs1(inst), im = imm_i(inst);
      const addr = cpu.registerSet.getRegisterU(s1) + im;
      switch (func3(inst)) {
        case 0:
          cpu.registerSet.setRegister(r, signExtend8(cpu.chip.readUint8(addr)));
          break;
        // lb
        case 1:
          cpu.registerSet.setRegister(r, signExtend16(cpu.chip.readUint16(addr)));
          break;
        // lh
        case 2:
          cpu.registerSet.setRegisterU(r, cpu.chip.readUint32(addr));
          break;
        // lw
        case 4:
          cpu.registerSet.setRegister(r, cpu.chip.readUint8(addr));
          break;
        // lbu
        case 5:
          cpu.registerSet.setRegister(r, cpu.chip.readUint16(addr));
          break;
        // lhu
        default:
          throw Error(`Invalid LOAD func3 ${func3(inst)}`);
      }
    }
    function executeMiscMem(inst, cpu) {
    }
    function executeOpImm(inst, cpu) {
      const r = rd(inst), s1 = rs1(inst);
      const rs = cpu.registerSet;
      switch (func3(inst)) {
        case 0:
          rs.setRegisterU(r, rs.getRegisterU(s1) + imm_i(inst) >>> 0);
          break;
        case 1: {
          const sh = shamt(inst), f7 = func7(inst), imu = immU_i(inst);
          if (f7 === 0)
            rs.setRegisterU(r, rs.getRegisterU(s1) << sh);
          else if (f7 === 20)
            rs.setRegister(r, rs.getRegister(s1) | 1 << sh);
          else if (f7 === 36)
            rs.setRegister(r, rs.getRegister(s1) & ~(1 << sh));
          else if (f7 === 52)
            rs.setRegister(r, rs.getRegister(s1) ^ 1 << sh);
          else if (imu === 1537) {
            const t = rs.getRegister(s1) >>> 0;
            rs.setRegister(r, t === 0 ? 32 : 31 - Math.clz32(t & -t));
          } else if (imu === 1538) {
            let t = rs.getRegister(s1) >>> 0;
            t = t - (t >> 1 & 1431655765);
            t = (t & 858993459) + (t >> 2 & 858993459);
            rs.setRegister(r, (t + (t >> 4) & 252645135) * 16843009 >> 24);
          } else if (imu === 1541) {
            rs.setRegister(r, signExtend16(rs.getRegisterU(s1) & 65535));
          } else if (imu === 1540) {
            rs.setRegister(r, signExtend8(rs.getRegisterU(s1) & 255));
          } else if ((inst & 4293947519) === 1610616851) {
            rs.setRegister(r, Math.clz32(rs.getRegisterU(s1)));
          } else if (imu === 143) {
            const u = rs.getRegisterU(s1);
            let result = 0;
            for (let i = 0; i < 16; i++) {
              result |= (u >>> 16 + i & 1) << 2 * i;
              result |= (u >>> i & 1) << 2 * i + 1;
            }
            rs.setRegisterU(r, result >>> 0);
          } else
            throw Error(`Unknown OP-IMM func3=1, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 2:
          rs.setRegister(r, rs.getRegister(s1) < imm_i(inst) ? 1 : 0);
          break;
        // slti
        case 3:
          rs.setRegister(r, rs.getRegisterU(s1) < immU_i(inst) ? 1 : 0);
          break;
        // sltiu
        case 4:
          rs.setRegister(r, rs.getRegister(s1) ^ imm_i(inst));
          break;
        // xori
        case 5: {
          const sh = shamt(inst), f7 = func7(inst), imu = immU_i(inst), v = rs.getRegister(s1);
          if (f7 === 0)
            rs.setRegister(r, v >>> sh);
          else if (f7 === 32)
            rs.setRegister(r, v >> sh);
          else if (f7 === 36)
            rs.setRegister(r, v >>> sh & 1);
          else if (f7 === 48) {
            const u = rs.getRegisterU(s1);
            rs.setRegister(r, u << 32 - sh >>> 0 | u >>> sh);
          } else if (imu === 1688) {
            rs.setRegisterU(r, (v >>> 24 | v >>> 8 & 65280 | v << 8 & 16711680 | (v & 255) << 24 >>> 0) >>> 0);
          } else if (imu === 1671) {
            const u = rs.getRegisterU(s1);
            let result = 0;
            for (let i = 0; i < 32; i += 8) {
              let by = u >>> i & 255;
              by = (by & 240) >> 4 | (by & 15) << 4;
              by = (by & 204) >> 2 | (by & 51) << 2;
              by = (by & 170) >> 1 | (by & 85) << 1;
              result |= by << i;
            }
            rs.setRegisterU(r, result >>> 0);
          } else if (imu === 647) {
            const u = rs.getRegisterU(s1);
            let result = 0;
            for (let i = 0; i < 32; i += 8) {
              if (u & 128 << i)
                result |= 255 << i;
            }
            rs.setRegisterU(r, result >>> 0);
          } else if (imu === 143) {
            const u = rs.getRegisterU(s1);
            let result = 0;
            for (let i = 0; i < 16; i++) {
              result |= (u >>> 2 * i + 1 & 1) << i;
              result |= (u >>> 2 * i & 1) << 16 + i;
            }
            rs.setRegisterU(r, result >>> 0);
          } else
            throw Error(`Unknown OP-IMM func3=5, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 6:
          rs.setRegister(r, rs.getRegister(s1) | imm_i(inst));
          break;
        // ori
        case 7:
          rs.setRegister(r, rs.getRegister(s1) & imm_i(inst));
          break;
        // andi
        default:
          throw Error(`Invalid OP-IMM func3 ${func3(inst)}`);
      }
    }
    function executeStore(inst, cpu) {
      const s1 = rs1(inst), s2 = rs2(inst);
      const addr = cpu.registerSet.getRegister(s1) + imm_s(inst);
      const v = cpu.registerSet.getRegister(s2);
      switch (func3(inst)) {
        case 0:
          cpu.chip.writeUint8(addr, v & 255);
          break;
        // sb
        case 1:
          cpu.chip.writeUint16(addr, v & 65535);
          break;
        // sh
        case 2:
          cpu.chip.writeUint32(addr, v);
          break;
        // sw
        default:
          throw Error(`Invalid STORE func3 ${func3(inst)}`);
      }
    }
    function executeAmo(inst, cpu) {
      if (func3(inst) !== 2)
        throw Error(`Invalid AMO func3 ${func3(inst)}`);
      const funct5 = inst >>> 27 & 31;
      const r = rd(inst), s1 = rs1(inst), s2 = rs2(inst);
      const rs = cpu.registerSet, chip = cpu.chip;
      const addr = rs.getRegisterU(s1);
      if (funct5 === 2) {
        rs.setRegisterU(r, chip.readUint32(addr));
        cpu.lr_addr = addr & ~15;
        cpu.otherCore.invalidateLrReservation(addr);
        cpu.cycles += 3;
        return;
      }
      if (funct5 === 3) {
        if (cpu.lr_addr === (addr & ~15)) {
          chip.writeUint32(addr, rs.getRegisterU(s2));
          rs.setRegisterU(r, 0);
        } else {
          rs.setRegisterU(r, 1);
        }
        cpu.lr_addr = -1;
        cpu.cycles += 3;
        return;
      }
      const v = rs.getRegisterU(s2);
      const mem = chip.readUint32(addr);
      rs.setRegisterU(r, mem);
      const store = (val) => {
        chip.writeUint32(addr, val);
        cpu.otherCore.invalidateLrReservation(addr);
      };
      switch (funct5) {
        case 0:
          store(mem + v >>> 0);
          break;
        // amoadd.w
        case 1:
          store(v);
          break;
        // amoswap.w
        case 4:
          store(mem ^ v);
          break;
        // amoxor.w
        case 8:
          store(mem | v);
          break;
        // amoor.w
        case 12:
          store(mem & v);
          break;
        // amoand.w
        case 16: {
          const ms = mem | 0, vs = v | 0;
          store(ms < vs ? mem : v);
          break;
        }
        case 20: {
          const ms = mem | 0, vs = v | 0;
          store(ms > vs ? mem : v);
          break;
        }
        case 24:
          store(mem < v ? mem : v);
          break;
        // amominu.w (unsigned)
        case 28:
          store(mem > v ? mem : v);
          break;
        // amomaxu.w (unsigned)
        default:
          throw Error(`Unknown AMO funct5: 0x${funct5.toString(16)}`);
      }
      cpu.cycles += 3;
    }
    function executeOp(inst, cpu) {
      const r = rd(inst), s1 = rs1(inst), s2 = rs2(inst);
      const rs = cpu.registerSet;
      switch (func3(inst)) {
        case 0: {
          const a = rs.getRegister(s1), b = rs.getRegister(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a + b);
          else if (f7 === 32)
            rs.setRegister(r, a - b);
          else if (f7 === 1)
            rs.setRegister(r, Math.imul(a, b));
          else
            throw Error(`Unknown OP func3=0, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 1: {
          const a = rs.getRegister(s1), b = rs.getRegisterU(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a << b);
          else if (f7 === 1) {
            const bs = rs.getRegister(s2);
            let hi = umulh(a >>> 0, bs >>> 0);
            if (a < 0)
              hi = hi - (bs >>> 0) | 0;
            if (bs < 0)
              hi = hi - (a >>> 0) | 0;
            rs.setRegister(r, hi);
          } else if (f7 === 20)
            rs.setRegister(r, a | 1 << (b & 31));
          else if (f7 === 36)
            rs.setRegister(r, a & ~(1 << (b & 31)));
          else if (f7 === 48) {
            const sh = b & 31;
            rs.setRegister(r, (a << sh | a >>> 32 - sh) >>> 0);
          } else if (f7 === 52)
            rs.setRegister(r, a ^ 1 << (b & 31));
          else
            throw Error(`Unknown OP func3=1, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 2: {
          const f7 = func7(inst);
          if (f7 === 0) {
            if (r === 0 && s1 === 0) {
              if (s2 === 0) {
                if (cpu.eventRegistered) {
                  cpu.eventRegistered = false;
                } else if (cpu.wakingInterruptPending()) {
                  cpu.interruptsUpdated = true;
                } else {
                  cpu.waiting = true;
                  cpu.waitingOnBlock = true;
                }
                return;
              } else if (s2 === 1) {
                cpu.fireSEV();
                return;
              }
            }
            rs.setRegister(r, rs.getRegister(s1) < rs.getRegister(s2) ? 1 : 0);
          } else if (f7 === 1) {
            const a = rs.getRegister(s1);
            const b = rs.getRegisterU(s2);
            let hi = umulh(a >>> 0, b);
            if (a < 0)
              hi = hi - b | 0;
            rs.setRegister(r, hi);
          } else if (f7 === 16) {
            rs.setRegister(r, (rs.getRegister(s1) << 1) + rs.getRegister(s2) & 4294967295);
          } else
            throw Error(`Unknown OP func3=2, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 3: {
          const a = rs.getRegisterU(s1), b = rs.getRegisterU(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a < b ? 1 : 0);
          else if (f7 === 1)
            rs.setRegisterU(r, umulh(a, b));
          else
            throw Error(`Unknown OP func3=3, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 4: {
          const a = rs.getRegister(s1), b = rs.getRegister(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a ^ b);
          else if (f7 === 1) {
            if (b === 0)
              rs.setRegisterU(r, 4294967295);
            else if (a >>> 0 === 2147483648 && b >>> 0 === 4294967295)
              rs.setRegisterU(r, 2147483648);
            else
              rs.setRegister(r, a / b | 0);
            cpu.cycles += 17;
          } else if (f7 === 16)
            rs.setRegister(r, (a << 2) + b & 4294967295);
          else if (f7 === 4)
            rs.setRegister(r, a & 65535 | (b & 65535) << 16);
          else if (f7 === 5)
            rs.setRegister(r, a < b ? a : b);
          else if (f7 === 32)
            rs.setRegister(r, ~a ^ b);
          else
            throw Error(`Unknown OP func3=4, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 5: {
          const a = rs.getRegister(s1), b = rs.getRegister(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a >>> b);
          else if (f7 === 5) {
            const u1 = a >>> 0, u2 = b >>> 0;
            rs.setRegister(r, u1 < u2 ? u1 : u2);
          } else if (f7 === 32)
            rs.setRegister(r, a >> b);
          else if (f7 === 36)
            rs.setRegister(r, a >>> (b & 31) & 1);
          else if (f7 === 48) {
            const sh = b & 31;
            const u = rs.getRegisterU(s1);
            rs.setRegister(r, u << 32 - sh >>> 0 | u >>> sh);
          } else if (f7 === 1) {
            if (b === 0)
              rs.setRegisterU(r, 4294967295);
            else
              rs.setRegister(r, (a >>> 0) / (b >>> 0) >>> 0);
            cpu.cycles += 17;
          } else
            throw Error(`Unknown OP func3=5, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 6: {
          const a = rs.getRegister(s1), b = rs.getRegister(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a | b);
          else if (f7 === 1) {
            rs.setRegister(r, b === 0 ? a : a % b);
            cpu.cycles += 17;
          } else if (f7 === 5)
            rs.setRegister(r, a > b ? a : b);
          else if (f7 === 32)
            rs.setRegister(r, a | ~b);
          else if (f7 === 16)
            rs.setRegister(r, (a << 3) + b & 4294967295);
          else
            throw Error(`Unknown OP func3=6, func7: 0x${f7.toString(16)}`);
          break;
        }
        case 7: {
          const a = rs.getRegister(s1), b = rs.getRegister(s2), f7 = func7(inst);
          if (f7 === 0)
            rs.setRegister(r, a & b);
          else if (f7 === 32)
            rs.setRegister(r, a & ~b);
          else if (f7 === 4)
            rs.setRegister(r, a & 255 | (b & 255) << 8);
          else if (f7 === 5)
            rs.setRegisterU(r, (a >>> 0 > b >>> 0 ? a : b) >>> 0);
          else if (f7 === 1) {
            rs.setRegisterU(r, (b === 0 ? a : (a >>> 0) % (b >>> 0)) >>> 0);
            cpu.cycles += 17;
          } else
            throw Error(`Unknown OP func3=7, func7: 0x${f7.toString(16)}`);
          break;
        }
        default:
          throw Error(`Invalid OP func3 ${func3(inst)}`);
      }
    }
    function executeBranch(inst, cpu) {
      const s1 = rs1(inst), s2 = rs2(inst), im = imm_b(inst);
      const rs = cpu.registerSet;
      let taken = false;
      switch (func3(inst)) {
        case 0:
          taken = rs.getRegister(s1) === rs.getRegister(s2);
          break;
        // beq
        case 1:
          taken = rs.getRegister(s1) !== rs.getRegister(s2);
          break;
        // bne
        case 4:
          taken = rs.getRegister(s1) < rs.getRegister(s2);
          break;
        // blt
        case 5:
          taken = rs.getRegister(s1) >= rs.getRegister(s2);
          break;
        // bge
        case 6:
          taken = rs.getRegisterU(s1) < rs.getRegisterU(s2);
          break;
        // bltu
        case 7:
          taken = rs.getRegisterU(s1) >= rs.getRegisterU(s2);
          break;
        // bgeu
        default:
          throw Error(`Invalid BRANCH func3 ${func3(inst)}`);
      }
      if (taken)
        cpu.next_pc = cpu.pc + im;
      cpu.h3_branch_cycles(taken);
    }
    function executeJalr(inst, cpu) {
      if (func3(inst) !== 0)
        throw Error(`Invalid JALR func3 ${func3(inst)}`);
      const target = cpu.registerSet.getRegister(rs1(inst)) + imm_i(inst);
      cpu.registerSet.setRegister(rd(inst), cpu.pc + cpu.inst_length);
      cpu.next_pc = target;
      cpu.cycles++;
    }
    function executeLui(inst, cpu) {
      cpu.registerSet.setRegisterU(rd(inst), imm_u(inst));
    }
    function executeAuipc(inst, cpu) {
      cpu.registerSet.setRegister(rd(inst), imm_u(inst) + cpu.pc);
    }
    function checkTraceMagic(cpu, magicStart) {
      if (cpu.chip.readUint16(magicStart) === 43981 && cpu.chip.readUint16(magicStart + 2) === 65535) {
        let profTag = "";
        for (let i = magicStart + 4; ; i++) {
          const ch = cpu.chip.readUint8(i);
          if (ch === 0)
            break;
          profTag += String.fromCharCode(ch);
        }
        cpu.chip.onTrace(cpu.mhartid, cpu.pc, profTag);
      }
    }
    function executeJal(inst, cpu) {
      cpu.registerSet.setRegister(rd(inst), cpu.pc + cpu.inst_length);
      checkTraceMagic(cpu, cpu.pc + cpu.inst_length);
      cpu.next_pc = cpu.pc + imm_j(inst);
      cpu.cycles++;
    }
    function executeSystem(inst, cpu) {
      const rs = cpu.registerSet;
      switch (func3(inst)) {
        case 0: {
          switch (inst >>> 0) {
            case 807403635: {
              let mstatus = cpu.getCSR(768, 0);
              mstatus &= ~(3 << 11);
              mstatus &= ~8;
              mstatus |= mstatus >>> 4 & 8;
              mstatus |= 1 << 7;
              cpu.setCSR(768, mstatus, 0);
              cpu.next_pc = cpu.getCSR(833, 0);
              cpu.cycles++;
              cpu.updateMEICONTEXT_priority_restore();
              cpu.interruptsUpdated = true;
              break;
            }
            case 115:
              cpu.trapEntry(11, true);
              break;
            // ecall (M-mode)
            case 1048691:
              cpu.trapEntry(3, true);
              break;
            // ebreak
            case 273678451:
              if (cpu.wakingInterruptPending()) {
                cpu.interruptsUpdated = true;
              } else {
                cpu.waiting = true;
                cpu.waitingOnBlock = false;
              }
              break;
            // wfi
            default:
              throw Error(`Unknown SYSTEM instruction 0x${(inst >>> 0).toString(16)}`);
          }
          break;
        }
        case 1: {
          const csr = immU_i(inst), r = rd(inst), s1 = rs1(inst);
          const newVal = rs.getRegister(s1);
          if (r !== 0)
            rs.setRegister(r, cpu.getCSR(csr, newVal));
          cpu.setCSR(csr, newVal, newVal);
          break;
        }
        case 2: {
          const csr = immU_i(inst), r = rd(inst), s1 = rs1(inst);
          const orVal = rs.getRegister(s1);
          const old = cpu.getCSR(csr, orVal);
          if (s1 !== 0)
            cpu.setCSR(csr, old | orVal, orVal);
          rs.setRegister(r, old);
          break;
        }
        case 3: {
          const csr = immU_i(inst), r = rd(inst), s1 = rs1(inst);
          const notVal = rs.getRegister(s1);
          const old = cpu.getCSR(csr, notVal);
          if (notVal !== 0)
            cpu.setCSR(csr, old & ~notVal, notVal);
          rs.setRegister(r, old);
          break;
        }
        case 5: {
          const csr = immU_i(inst), r = rd(inst), imm5 = rs1(inst);
          if (r !== 0)
            rs.setRegister(r, cpu.getCSR(csr, imm5));
          cpu.setCSR(csr, imm5, imm5);
          break;
        }
        case 6: {
          const csr = immU_i(inst), r = rd(inst), imm5 = rs1(inst);
          const old = cpu.getCSR(csr, imm5);
          if (imm5 !== 0)
            cpu.setCSR(csr, old | imm5, imm5);
          rs.setRegister(r, old);
          break;
        }
        case 7: {
          const csr = immU_i(inst), r = rd(inst), imm5 = rs1(inst);
          const old = cpu.getCSR(csr, imm5);
          if (imm5 !== 0)
            cpu.setCSR(csr, old & ~imm5, imm5);
          rs.setRegister(r, old);
          break;
        }
        default:
          throw Error(`Invalid SYSTEM func3 ${func3(inst)}`);
      }
    }
    function executeCustom0(inst, cpu) {
      const c_ident = inst & 3791679615;
      const size = inst >>> 26 & 7;
      if (c_ident === 11) {
        const sh = cpu.registerSet.getRegisterU(rs2(inst));
        let v = cpu.registerSet.getRegisterU(rs1(inst)) >>> sh;
        cpu.registerSet.setRegisterU(rd(inst), v & (2 << size) - 1);
      } else if (c_ident === 16395) {
        let v = cpu.registerSet.getRegisterU(rs1(inst)) >>> rs2(inst);
        cpu.registerSet.setRegisterU(rd(inst), v & (2 << size) - 1);
      } else {
        throw Error(`Invalid CUSTOM0 instruction 0x${inst.toString(16)}`);
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/irq_rp2350.js
var require_irq_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/irq_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.MAX_HARDWARE_IRQ = exports2.IRQ = void 0;
    var IRQ;
    (function(IRQ2) {
      IRQ2[IRQ2["TIMER0_IRQ_0"] = 0] = "TIMER0_IRQ_0";
      IRQ2[IRQ2["TIMER0_IRQ_1"] = 1] = "TIMER0_IRQ_1";
      IRQ2[IRQ2["TIMER0_IRQ_2"] = 2] = "TIMER0_IRQ_2";
      IRQ2[IRQ2["TIMER0_IRQ_3"] = 3] = "TIMER0_IRQ_3";
      IRQ2[IRQ2["TIMER1_IRQ_0"] = 4] = "TIMER1_IRQ_0";
      IRQ2[IRQ2["TIMER1_IRQ_1"] = 5] = "TIMER1_IRQ_1";
      IRQ2[IRQ2["TIMER1_IRQ_2"] = 6] = "TIMER1_IRQ_2";
      IRQ2[IRQ2["TIMER1_IRQ_3"] = 7] = "TIMER1_IRQ_3";
      IRQ2[IRQ2["PWM_IRQ_WRAP_0"] = 8] = "PWM_IRQ_WRAP_0";
      IRQ2[IRQ2["PWM_IRQ_WRAP_1"] = 9] = "PWM_IRQ_WRAP_1";
      IRQ2[IRQ2["DMA_IRQ_0"] = 10] = "DMA_IRQ_0";
      IRQ2[IRQ2["DMA_IRQ_1"] = 11] = "DMA_IRQ_1";
      IRQ2[IRQ2["DMA_IRQ_2"] = 12] = "DMA_IRQ_2";
      IRQ2[IRQ2["DMA_IRQ_3"] = 13] = "DMA_IRQ_3";
      IRQ2[IRQ2["USBCTRL_IRQ"] = 14] = "USBCTRL_IRQ";
      IRQ2[IRQ2["PIO0_IRQ_0"] = 15] = "PIO0_IRQ_0";
      IRQ2[IRQ2["PIO0_IRQ_1"] = 16] = "PIO0_IRQ_1";
      IRQ2[IRQ2["PIO1_IRQ_0"] = 17] = "PIO1_IRQ_0";
      IRQ2[IRQ2["PIO1_IRQ_1"] = 18] = "PIO1_IRQ_1";
      IRQ2[IRQ2["PIO2_IRQ_0"] = 19] = "PIO2_IRQ_0";
      IRQ2[IRQ2["PIO2_IRQ_1"] = 20] = "PIO2_IRQ_1";
      IRQ2[IRQ2["IO_IRQ_BANK0"] = 21] = "IO_IRQ_BANK0";
      IRQ2[IRQ2["IO_IRQ_BANK0_NS"] = 22] = "IO_IRQ_BANK0_NS";
      IRQ2[IRQ2["IO_IRQ_QSPI"] = 23] = "IO_IRQ_QSPI";
      IRQ2[IRQ2["IO_IRQ_QSPI_NS"] = 24] = "IO_IRQ_QSPI_NS";
      IRQ2[IRQ2["SIO_IRQ_FIFO"] = 25] = "SIO_IRQ_FIFO";
      IRQ2[IRQ2["SIO_IRQ_BELL"] = 26] = "SIO_IRQ_BELL";
      IRQ2[IRQ2["SIO_IRQ_FIFO_NS"] = 27] = "SIO_IRQ_FIFO_NS";
      IRQ2[IRQ2["SIO_IRQ_BELL_NS"] = 28] = "SIO_IRQ_BELL_NS";
      IRQ2[IRQ2["SIO_IRQ_MTIMECMP"] = 29] = "SIO_IRQ_MTIMECMP";
      IRQ2[IRQ2["CLOCKS_IRQ"] = 30] = "CLOCKS_IRQ";
      IRQ2[IRQ2["SPI0_IRQ"] = 31] = "SPI0_IRQ";
      IRQ2[IRQ2["SPI1_IRQ"] = 32] = "SPI1_IRQ";
      IRQ2[IRQ2["UART0_IRQ"] = 33] = "UART0_IRQ";
      IRQ2[IRQ2["UART1_IRQ"] = 34] = "UART1_IRQ";
      IRQ2[IRQ2["ADC_IRQ_FIFO"] = 35] = "ADC_IRQ_FIFO";
      IRQ2[IRQ2["I2C0_IRQ"] = 36] = "I2C0_IRQ";
      IRQ2[IRQ2["I2C1_IRQ"] = 37] = "I2C1_IRQ";
      IRQ2[IRQ2["OTP_IRQ"] = 38] = "OTP_IRQ";
      IRQ2[IRQ2["TRNG_IRQ"] = 39] = "TRNG_IRQ";
      IRQ2[IRQ2["PROC0_IRQ_CTI"] = 40] = "PROC0_IRQ_CTI";
      IRQ2[IRQ2["PROC1_IRQ_CTI"] = 41] = "PROC1_IRQ_CTI";
      IRQ2[IRQ2["PLL_SYS_IRQ"] = 42] = "PLL_SYS_IRQ";
      IRQ2[IRQ2["PLL_USB_IRQ"] = 43] = "PLL_USB_IRQ";
      IRQ2[IRQ2["POWMAN_IRQ_POW"] = 44] = "POWMAN_IRQ_POW";
      IRQ2[IRQ2["POWMAN_IRQ_TIMER"] = 45] = "POWMAN_IRQ_TIMER";
      IRQ2[IRQ2["SPAREIRQ_IRQ_0"] = 46] = "SPAREIRQ_IRQ_0";
      IRQ2[IRQ2["SPAREIRQ_IRQ_1"] = 47] = "SPAREIRQ_IRQ_1";
      IRQ2[IRQ2["SPAREIRQ_IRQ_2"] = 48] = "SPAREIRQ_IRQ_2";
      IRQ2[IRQ2["SPAREIRQ_IRQ_3"] = 49] = "SPAREIRQ_IRQ_3";
      IRQ2[IRQ2["SPAREIRQ_IRQ_4"] = 40] = "SPAREIRQ_IRQ_4";
      IRQ2[IRQ2["SPAREIRQ_IRQ_5"] = 51] = "SPAREIRQ_IRQ_5";
    })(IRQ || (exports2.IRQ = IRQ = {}));
    exports2.MAX_HARDWARE_IRQ = IRQ.SPAREIRQ_IRQ_5;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/bootram.js
var require_bootram = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/bootram.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPBootRAM = void 0;
    var peripheral_12 = require_peripheral();
    var BOOTLOCK_ST = 2056;
    var BOOTLOCK0 = 2060;
    var BOOTLOCK7 = 2088;
    var WRITE_ONCE0 = 2048;
    var WRITE_ONCE1 = 2052;
    var RPBootRAM = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.byteAddressable = true;
        this.bootram = Array(256).fill(0);
        this.write_once = [0, 0];
        this.spinLock = 0;
      }
      readUint32(offset) {
        if (offset >= BOOTLOCK0 && offset <= BOOTLOCK7) {
          const bitIndexMask = 1 << (offset - BOOTLOCK0) / 4;
          if (this.spinLock & bitIndexMask) {
            return 0;
          } else {
            this.spinLock |= bitIndexMask;
            return bitIndexMask;
          }
        }
        if (offset == BOOTLOCK_ST)
          return this.spinLock;
        if (offset >= WRITE_ONCE0 && offset <= WRITE_ONCE1) {
          return this.write_once[offset - WRITE_ONCE0 >>> 2];
        }
        return this.bootram[offset >>> 2];
      }
      writeUint32(offset, value) {
        if (offset >= BOOTLOCK0 && offset <= BOOTLOCK7) {
          const bitIndexMask = ~(1 << (offset - BOOTLOCK0) / 4);
          this.spinLock &= bitIndexMask;
          return;
        }
        if (offset >= WRITE_ONCE0 && offset <= WRITE_ONCE1) {
          this.write_once[offset - WRITE_ONCE0 >>> 2] |= value;
          return;
        }
        this.bootram[offset >>> 2] = value;
      }
    };
    exports2.RPBootRAM = RPBootRAM;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/powman_rp2350.js
var require_powman_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/powman_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350POWMAN = void 0;
    var peripheral_12 = require_peripheral();
    var BADPASSWD = 0;
    var SET_TIME_63TO48 = 96;
    var SET_TIME_47TO32 = 100;
    var SET_TIME_31TO16 = 104;
    var SET_TIME_15TO0 = 108;
    var READ_TIME_UPPER = 112;
    var READ_TIME_LOWER = 116;
    var TIMER = 136;
    var PASSWORD = 23294;
    var TIMER_RUN = 1 << 1;
    var TIMER_CLEAR = 1 << 2;
    var TIMER_USING_LPOSC = 1 << 17;
    var TWO32 = 4294967296;
    var REG_WORDS = 256 >> 2;
    var RP2350POWMAN = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.baseMs = 0;
        this.runStartNanos = 0;
        this.running = false;
        this.badPasswd = false;
        this.setWords = new Uint16Array(4);
        this.regs = new Uint32Array(REG_WORDS);
      }
      nowMs() {
        if (!this.running)
          return this.baseMs;
        return this.baseMs + (this.rp2040.clock.nanos - this.runStartNanos) / 1e6;
      }
      readUint32(offset) {
        switch (offset) {
          case BADPASSWD:
            return this.badPasswd ? 1 : 0;
          case READ_TIME_LOWER:
            return Math.floor(this.nowMs()) % TWO32 >>> 0;
          case READ_TIME_UPPER:
            return Math.floor(Math.floor(this.nowMs()) / TWO32) >>> 0;
          case TIMER:
            return (this.regs[TIMER >> 2] | (this.running ? TIMER_RUN | TIMER_USING_LPOSC : 0)) >>> 0;
        }
        if (offset < 256)
          return this.regs[offset >> 2];
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if ((value >>> 16 & 65535) !== PASSWORD) {
          this.badPasswd = true;
          return;
        }
        const data = value & 65535;
        switch (offset) {
          case BADPASSWD:
            this.badPasswd = false;
            return;
          case SET_TIME_15TO0:
            this.applySet(0, data);
            return;
          case SET_TIME_31TO16:
            this.applySet(1, data);
            return;
          case SET_TIME_47TO32:
            this.applySet(2, data);
            return;
          case SET_TIME_63TO48:
            this.applySet(3, data);
            return;
          case TIMER:
            if (data & TIMER_CLEAR) {
              this.baseMs = 0;
              this.setWords.fill(0);
              this.runStartNanos = this.rp2040.clock.nanos;
            }
            if (data & TIMER_RUN) {
              if (!this.running) {
                this.baseMs = this.nowMs();
                this.runStartNanos = this.rp2040.clock.nanos;
                this.running = true;
              }
            } else if (this.running) {
              this.baseMs = this.nowMs();
              this.running = false;
            }
            this.regs[TIMER >> 2] = data & ~(TIMER_RUN | TIMER_CLEAR);
            return;
        }
        if (offset < 256)
          this.regs[offset >> 2] = data;
      }
      applySet(index, data) {
        this.setWords[index] = data & 65535;
        const lo = (this.setWords[0] | this.setWords[1] << 16) >>> 0;
        const hi = (this.setWords[2] | this.setWords[3] << 16) >>> 0;
        this.baseMs = hi * TWO32 + lo;
        if (this.running)
          this.runStartNanos = this.rp2040.clock.nanos;
      }
    };
    exports2.RP2350POWMAN = RP2350POWMAN;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/psm_rp2350.js
var require_psm_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/psm_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350PSM = void 0;
    var peripheral_12 = require_peripheral();
    var FRCE_ON = 0;
    var FRCE_OFF = 4;
    var WDSEL = 8;
    var DONE = 12;
    var PSM_BITS_MASK = 131071;
    var RP2350PSM = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.frceOn = 0;
        this.frceOff = 0;
        this.wdsel = 0;
      }
      readUint32(offset) {
        switch (offset) {
          case FRCE_ON:
            return this.frceOn;
          case FRCE_OFF:
            return this.frceOff;
          case WDSEL:
            return this.wdsel;
          case DONE:
            return PSM_BITS_MASK & ~this.frceOff | this.frceOn & this.frceOff;
        }
        return 0;
      }
      writeUint32(offset, value) {
        switch (offset) {
          case FRCE_ON:
            this.frceOn = value & PSM_BITS_MASK;
            break;
          case FRCE_OFF:
            this.frceOff = value & PSM_BITS_MASK;
            break;
          case WDSEL:
            this.wdsel = value & PSM_BITS_MASK;
            break;
        }
      }
    };
    exports2.RP2350PSM = RP2350PSM;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/sha256_rp2350.js
var require_sha256_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/sha256_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350SHA256 = void 0;
    var peripheral_12 = require_peripheral();
    var CSR_OFFSET = 0;
    var WDATA_OFFSET = 4;
    var SUM0_OFFSET = 8;
    var SUM7_OFFSET = 36;
    var CSR_START_BIT = 1 << 0;
    var CSR_WDATA_READY_BIT = 1 << 1;
    var CSR_SUM_VALID_BIT = 1 << 2;
    var CSR_BSWAP_BIT = 1 << 12;
    var SHA256_IV = [
      1779033703,
      3144134277,
      1013904242,
      2773480762,
      1359893119,
      2600822924,
      528734635,
      1541459225
    ];
    var K = new Uint32Array([
      1116352408,
      1899447441,
      3049323471,
      3921009573,
      961987163,
      1508970993,
      2453635748,
      2870763221,
      3624381080,
      310598401,
      607225278,
      1426881987,
      1925078388,
      2162078206,
      2614888103,
      3248222580,
      3835390401,
      4022224774,
      264347078,
      604807628,
      770255983,
      1249150122,
      1555081692,
      1996064986,
      2554220882,
      2821834349,
      2952996808,
      3210313671,
      3336571891,
      3584528711,
      113926993,
      338241895,
      666307205,
      773529912,
      1294757372,
      1396182291,
      1695183700,
      1986661051,
      2177026350,
      2456956037,
      2730485921,
      2820302411,
      3259730800,
      3345764771,
      3516065817,
      3600352804,
      4094571909,
      275423344,
      430227734,
      506948616,
      659060556,
      883997877,
      958139571,
      1322822218,
      1537002063,
      1747873779,
      1955562222,
      2024104815,
      2227730452,
      2361852424,
      2428436474,
      2756734187,
      3204031479,
      3329325298
    ]);
    function rotr(x, n) {
      return (x >>> n | x << 32 - n) >>> 0;
    }
    function byteswap(w) {
      return (w >>> 24 & 255 | w >>> 8 & 65280 | w << 8 & 16711680 | w << 24 & 4278190080) >>> 0;
    }
    function sha256Compress(state, block) {
      const w = new Uint32Array(64);
      for (let i = 0; i < 16; i++)
        w[i] = block[i];
      for (let i = 16; i < 64; i++) {
        const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3) >>> 0;
        const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10) >>> 0;
        w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let i = 0; i < 64; i++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = (e & f ^ ~e & g) >>> 0;
        const temp1 = h + S1 + ch + K[i] + w[i] >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = (a & b ^ a & c ^ b & c) >>> 0;
        const temp2 = S0 + maj >>> 0;
        h = g;
        g = f;
        f = e;
        e = d + temp1 >>> 0;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2 >>> 0;
      }
      state[0] = state[0] + a >>> 0;
      state[1] = state[1] + b >>> 0;
      state[2] = state[2] + c >>> 0;
      state[3] = state[3] + d >>> 0;
      state[4] = state[4] + e >>> 0;
      state[5] = state[5] + f >>> 0;
      state[6] = state[6] + g >>> 0;
      state[7] = state[7] + h >>> 0;
    }
    var RP2350SHA256 = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.state = new Uint32Array(SHA256_IV);
        this.wordCount = 0;
        this.block = new Uint32Array(16);
        this.sumValid = true;
        this.bswap = true;
      }
      readUint32(offset) {
        if (offset === CSR_OFFSET) {
          let csr = CSR_WDATA_READY_BIT | 2 << 8;
          if (this.sumValid)
            csr |= CSR_SUM_VALID_BIT;
          if (this.bswap)
            csr |= CSR_BSWAP_BIT;
          return csr;
        }
        if (offset >= SUM0_OFFSET && offset <= SUM7_OFFSET && (offset & 3) === 0) {
          return this.state[offset - SUM0_OFFSET >>> 2];
        }
        return 0;
      }
      writeUint32(offset, value) {
        const v = value >>> 0;
        if (offset === CSR_OFFSET) {
          this.bswap = !!(v & CSR_BSWAP_BIT);
          if (v & CSR_START_BIT) {
            this.state = new Uint32Array(SHA256_IV);
            this.wordCount = 0;
            this.block = new Uint32Array(16);
            this.sumValid = false;
          }
        } else if (offset === WDATA_OFFSET) {
          if (this.wordCount >= 16)
            return;
          this.block[this.wordCount] = this.bswap ? byteswap(v) : v;
          this.wordCount++;
          if (this.wordCount === 16) {
            sha256Compress(this.state, this.block);
            this.wordCount = 0;
            this.sumValid = true;
          }
        }
      }
    };
    exports2.RP2350SHA256 = RP2350SHA256;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/trng_rp2350.js
var require_trng_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/trng_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350TRNG = void 0;
    var peripheral_12 = require_peripheral();
    var RNG_ISR_OFFSET = 260;
    var RNG_ICR_OFFSET = 264;
    var TRNG_VALID_OFFSET = 272;
    var EHR_DATA0_OFFSET = 276;
    var EHR_DATA5_OFFSET = 296;
    var RND_SOURCE_ENABLE_OFFSET = 300;
    var TRNG_SW_RESET_OFFSET = 320;
    var SEED = 592494814;
    var RP2350TRNG = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.state = SEED >>> 0;
        this.ehr = new Uint32Array(6);
        this.valid = false;
        this.enabled = false;
        this.regs = {};
      }
      nextWord() {
        let x = this.state;
        x ^= x << 13;
        x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5;
        this.state = x >>> 0;
        return this.state;
      }
      collect() {
        for (let i = 0; i < 6; i++)
          this.ehr[i] = this.nextWord();
        this.valid = true;
      }
      readUint32(offset) {
        var _a;
        switch (offset) {
          case RNG_ISR_OFFSET:
          case TRNG_VALID_OFFSET:
            return this.valid ? 1 : 0;
          case RND_SOURCE_ENABLE_OFFSET:
            return this.enabled ? 1 : 0;
          default:
            break;
        }
        if (offset >= EHR_DATA0_OFFSET && offset <= EHR_DATA5_OFFSET) {
          const value = this.ehr[offset - EHR_DATA0_OFFSET >>> 2];
          if (offset === EHR_DATA5_OFFSET) {
            this.valid = false;
            if (this.enabled)
              this.collect();
          }
          return value;
        }
        if (offset === TRNG_SW_RESET_OFFSET) {
          return 0;
        }
        return (_a = this.regs[offset]) !== null && _a !== void 0 ? _a : 0;
      }
      writeUint32(offset, value) {
        switch (offset) {
          case RND_SOURCE_ENABLE_OFFSET:
            this.enabled = !!(value & 1);
            if (this.enabled && !this.valid)
              this.collect();
            return;
          case TRNG_SW_RESET_OFFSET:
            if (value & 1) {
              this.state = SEED >>> 0;
              this.ehr.fill(0);
              this.valid = false;
              this.enabled = false;
            }
            return;
          case RNG_ICR_OFFSET:
            return;
          // interrupt clear — no-op
          default:
            break;
        }
        this.regs[offset] = value >>> 0;
      }
    };
    exports2.RP2350TRNG = RP2350TRNG;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/otp_data_rp2350.js
var require_otp_data_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/otp_data_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350OTPDataLegacy = exports2.RP2350OTPData = exports2.RP2350OTP = void 0;
    var peripheral_12 = require_peripheral();
    var OTP_ROWS = 4096;
    var RP2350OTP = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.fuse = new Uint16Array(OTP_ROWS);
        this.regs = new Uint32Array(512 >> 2);
      }
      readUint32(offset) {
        if (offset < this.regs.length * 4)
          return this.regs[offset >> 2];
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset < this.regs.length * 4) {
          this.regs[offset >> 2] = value >>> 0;
          return;
        }
        super.writeUint32(offset, value);
      }
    };
    exports2.RP2350OTP = RP2350OTP;
    var RP2350OTPData = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, otp) {
        super(rp2040, name);
        this.otp = otp;
      }
      readUint32(offset) {
        const row = offset >> 2;
        if (row < this.otp.fuse.length)
          return this.otp.fuse[row];
        return super.readUint32(offset);
      }
      writeUint32() {
      }
    };
    exports2.RP2350OTPData = RP2350OTPData;
    exports2.RP2350OTPDataLegacy = RP2350OTPData;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/dma_rp2350.js
var require_dma_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/dma_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPDMA = exports2.RPDMAChannel = exports2.DREQChannel = void 0;
    var peripheral_12 = require_peripheral();
    var DREQChannel;
    (function(DREQChannel2) {
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX0"] = 0] = "DREQ_PIO0_TX0";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX1"] = 1] = "DREQ_PIO0_TX1";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX2"] = 2] = "DREQ_PIO0_TX2";
      DREQChannel2[DREQChannel2["DREQ_PIO0_TX3"] = 3] = "DREQ_PIO0_TX3";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX0"] = 4] = "DREQ_PIO0_RX0";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX1"] = 5] = "DREQ_PIO0_RX1";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX2"] = 6] = "DREQ_PIO0_RX2";
      DREQChannel2[DREQChannel2["DREQ_PIO0_RX3"] = 7] = "DREQ_PIO0_RX3";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX0"] = 8] = "DREQ_PIO1_TX0";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX1"] = 9] = "DREQ_PIO1_TX1";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX2"] = 10] = "DREQ_PIO1_TX2";
      DREQChannel2[DREQChannel2["DREQ_PIO1_TX3"] = 11] = "DREQ_PIO1_TX3";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX0"] = 12] = "DREQ_PIO1_RX0";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX1"] = 13] = "DREQ_PIO1_RX1";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX2"] = 14] = "DREQ_PIO1_RX2";
      DREQChannel2[DREQChannel2["DREQ_PIO1_RX3"] = 15] = "DREQ_PIO1_RX3";
      DREQChannel2[DREQChannel2["DREQ_PIO2_TX0"] = 16] = "DREQ_PIO2_TX0";
      DREQChannel2[DREQChannel2["DREQ_PIO2_TX1"] = 17] = "DREQ_PIO2_TX1";
      DREQChannel2[DREQChannel2["DREQ_PIO2_TX2"] = 18] = "DREQ_PIO2_TX2";
      DREQChannel2[DREQChannel2["DREQ_PIO2_TX3"] = 19] = "DREQ_PIO2_TX3";
      DREQChannel2[DREQChannel2["DREQ_PIO2_RX0"] = 20] = "DREQ_PIO2_RX0";
      DREQChannel2[DREQChannel2["DREQ_PIO2_RX1"] = 21] = "DREQ_PIO2_RX1";
      DREQChannel2[DREQChannel2["DREQ_PIO2_RX2"] = 22] = "DREQ_PIO2_RX2";
      DREQChannel2[DREQChannel2["DREQ_PIO2_RX3"] = 23] = "DREQ_PIO2_RX3";
      DREQChannel2[DREQChannel2["DREQ_SPI0_TX"] = 24] = "DREQ_SPI0_TX";
      DREQChannel2[DREQChannel2["DREQ_SPI0_RX"] = 25] = "DREQ_SPI0_RX";
      DREQChannel2[DREQChannel2["DREQ_SPI1_TX"] = 26] = "DREQ_SPI1_TX";
      DREQChannel2[DREQChannel2["DREQ_SPI1_RX"] = 27] = "DREQ_SPI1_RX";
      DREQChannel2[DREQChannel2["DREQ_UART0_TX"] = 28] = "DREQ_UART0_TX";
      DREQChannel2[DREQChannel2["DREQ_UART0_RX"] = 29] = "DREQ_UART0_RX";
      DREQChannel2[DREQChannel2["DREQ_UART1_TX"] = 30] = "DREQ_UART1_TX";
      DREQChannel2[DREQChannel2["DREQ_UART1_RX"] = 31] = "DREQ_UART1_RX";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP0"] = 32] = "DREQ_PWM_WRAP0";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP1"] = 33] = "DREQ_PWM_WRAP1";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP2"] = 34] = "DREQ_PWM_WRAP2";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP3"] = 35] = "DREQ_PWM_WRAP3";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP4"] = 36] = "DREQ_PWM_WRAP4";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP5"] = 37] = "DREQ_PWM_WRAP5";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP6"] = 38] = "DREQ_PWM_WRAP6";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP7"] = 39] = "DREQ_PWM_WRAP7";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP8"] = 40] = "DREQ_PWM_WRAP8";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP9"] = 41] = "DREQ_PWM_WRAP9";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP10"] = 42] = "DREQ_PWM_WRAP10";
      DREQChannel2[DREQChannel2["DREQ_PWM_WRAP11"] = 43] = "DREQ_PWM_WRAP11";
      DREQChannel2[DREQChannel2["DREQ_I2C0_TX"] = 44] = "DREQ_I2C0_TX";
      DREQChannel2[DREQChannel2["DREQ_I2C0_RX"] = 45] = "DREQ_I2C0_RX";
      DREQChannel2[DREQChannel2["DREQ_I2C1_TX"] = 46] = "DREQ_I2C1_TX";
      DREQChannel2[DREQChannel2["DREQ_I2C1_RX"] = 47] = "DREQ_I2C1_RX";
      DREQChannel2[DREQChannel2["DREQ_ADC"] = 48] = "DREQ_ADC";
      DREQChannel2[DREQChannel2["DREQ_XIP_STREAM"] = 49] = "DREQ_XIP_STREAM";
      DREQChannel2[DREQChannel2["DREQ_XIP_QMITX"] = 50] = "DREQ_XIP_QMITX";
      DREQChannel2[DREQChannel2["DREQ_XIP_QMIRX"] = 51] = "DREQ_XIP_QMIRX";
      DREQChannel2[DREQChannel2["DREQ_HSTX"] = 52] = "DREQ_HSTX";
      DREQChannel2[DREQChannel2["DREQ_CORESIGHT"] = 53] = "DREQ_CORESIGHT";
      DREQChannel2[DREQChannel2["DREQ_SHA256"] = 54] = "DREQ_SHA256";
      DREQChannel2[DREQChannel2["DREQ_MAX"] = 55] = "DREQ_MAX";
    })(DREQChannel || (exports2.DREQChannel = DREQChannel = {}));
    var TREQ;
    (function(TREQ2) {
      TREQ2[TREQ2["Timer0"] = 59] = "Timer0";
      TREQ2[TREQ2["Timer1"] = 60] = "Timer1";
      TREQ2[TREQ2["Timer2"] = 61] = "Timer2";
      TREQ2[TREQ2["Timer3"] = 62] = "Timer3";
      TREQ2[TREQ2["Permanent"] = 63] = "Permanent";
    })(TREQ || (TREQ = {}));
    var CHANNEL_COUNT = 16;
    var REGISTERS_SIZE_PER_CHANNEL = 64;
    var DEBUG_REGISTER_START = 2048;
    var CHn_READ_ADDR = 0;
    var CHn_WRITE_ADDR = 4;
    var CHn_TRANS_COUNT = 8;
    var CHn_CTRL_TRIG = 12;
    var CHn_AL1_CTRL = 16;
    var CHn_AL1_READ_ADDR = 20;
    var CHn_AL1_WRITE_ADDR = 24;
    var CHn_AL1_TRANS_COUNT_TRIG = 28;
    var CHn_AL2_CTRL = 32;
    var CHn_AL2_TRANS_COUNT = 36;
    var CHn_AL2_READ_ADDR = 40;
    var CHn_AL2_WRITE_ADDR_TRIG = 44;
    var CHn_AL3_CTRL = 48;
    var CHn_AL3_WRITE_ADDR = 52;
    var CHn_AL3_TRANS_COUNT = 56;
    var CHn_AL3_READ_ADDR_TRIG = 60;
    var CHn_DBG_CTDREQ = 2048;
    var CHn_DBG_TCR = 2052;
    var INTR = 1024;
    var INTE0 = 1028;
    var INTF0 = 1032;
    var INTS0 = 1036;
    var INTE1 = 1044;
    var INTF1 = 1048;
    var INTS1 = 1052;
    var INTE2 = 1060;
    var INTF2 = 1064;
    var INTS2 = 1068;
    var INTE3 = 1076;
    var INTF3 = 1080;
    var INTS3 = 1084;
    var TIMER0 = 1088;
    var TIMER1 = 1092;
    var TIMER2 = 1096;
    var TIMER3 = 1100;
    var MULTI_CHAN_TRIGGER = 1104;
    var CHAN_ABORT = 1124;
    var N_CHANNELS = 1128;
    var AHB_ERROR = 1 << 31;
    var READ_ERROR = 1 << 30;
    var WRITE_ERROR = 1 << 29;
    var BUSY = 1 << 26;
    var SNIFF_EN = 1 << 25;
    var BSWAP = 1 << 24;
    var IRQ_QUIET = 1 << 23;
    var TREQ_SEL_MASK = 63;
    var TREQ_SEL_SHIFT = 17;
    var CHAIN_TO_MASK = 15;
    var CHAIN_TO_SHIFT = 13;
    var RING_SEL = 1 << 12;
    var RING_SIZE_MASK = 15;
    var RING_SIZE_SHIFT = 8;
    var INCR_WRITE_REV = 1 << 7;
    var INCR_WRITE = 1 << 6;
    var INCR_READ_REV = 1 << 5;
    var INCR_READ = 1 << 4;
    var DATA_SIZE_MASK = 3;
    var DATA_SIZE_SHIFT = 2;
    var HIGH_PRIORITY = 1 << 1;
    var EN = 1 << 0;
    var CHn_CTRL_TRIG_WRITE_MASK = 16777215;
    var CHn_CTRL_TRIG_WC_MASK = READ_ERROR | WRITE_ERROR;
    var RPDMAChannel = class {
      constructor(dma, rp2040, index) {
        this.dma = dma;
        this.rp2040 = rp2040;
        this.index = index;
        this.ctrl = 0;
        this.readAddr = 0;
        this.writeAddr = 0;
        this.transCount = 0;
        this.dreqCounter = 0;
        this.transCountReload = 0;
        this.transMode = 0;
        this.treqValue = 0;
        this.dataSize = 1;
        this.chainTo = 0;
        this.ringMask = 0;
        this.transferFn = () => 0;
        this.transfer8 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint8(this.writeAddr, rp20402.readUint8(this.readAddr));
        };
        this.transfer16 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint16(this.writeAddr, rp20402.readUint16(this.readAddr));
        };
        this.transferSwap16 = () => {
          const { rp2040: rp20402 } = this;
          const input = rp20402.readUint16(this.readAddr);
          rp20402.writeUint16(this.writeAddr, (input & 255) << 8 | input >> 8);
        };
        this.transfer32 = () => {
          const { rp2040: rp20402 } = this;
          rp20402.writeUint32(this.writeAddr, rp20402.readUint32(this.readAddr));
        };
        this.transferSwap32 = () => {
          const { rp2040: rp20402 } = this;
          const input = rp20402.readUint32(this.readAddr);
          rp20402.writeUint32(this.writeAddr, (input & 255) << 24 | (input & 65280) << 8 | (input & 16711680) >> 8 | input >> 24 & 255);
        };
        this.transfer = () => {
          var _a;
          const { ctrl, dataSize, ringMask } = this;
          this.transferFn();
          if (ctrl & INCR_READ) {
            if (ringMask && !(ctrl & RING_SEL)) {
              this.readAddr = this.readAddr & ~ringMask | this.readAddr + dataSize & ringMask;
            } else {
              this.readAddr += dataSize;
            }
          }
          if (ctrl & INCR_WRITE) {
            if (ringMask && ctrl & RING_SEL) {
              this.writeAddr = this.writeAddr & ~ringMask | this.writeAddr + dataSize & ringMask;
            } else {
              this.writeAddr += dataSize;
            }
          }
          if (this.transMode != 15) {
            this.transCount--;
          }
          if (this.transCount > 0) {
            this.scheduleTransfer();
          } else {
            if (!(this.ctrl & IRQ_QUIET)) {
              this.dma.intRaw |= 1 << this.index;
              this.dma.checkInterrupts();
            }
            if (this.chainTo !== this.index) {
              (_a = this.dma.channels[this.chainTo]) === null || _a === void 0 ? void 0 : _a.start();
            }
            if (this.transMode == 1) {
              this.transCount = this.transCountReload;
              this.scheduleTransfer();
            } else {
              this.ctrl &= ~BUSY;
            }
          }
        };
        this.transferAlarm = rp2040.clock.createAlarm(this.transfer);
        this.reset();
      }
      start() {
        if (!(this.ctrl & EN) || this.ctrl & BUSY) {
          return;
        }
        this.ctrl |= BUSY;
        this.transCount = this.transCountReload;
        if (this.transCount) {
          this.scheduleTransfer();
        }
      }
      get treq() {
        return this.treqValue;
      }
      get active() {
        return this.ctrl & EN && this.ctrl & BUSY;
      }
      scheduleTransfer() {
        if (this.dma.dreq[this.treqValue] || this.treqValue === TREQ.Permanent) {
          this.transferAlarm.schedule(0);
        } else {
          const delay = this.dma.getTimer(this.treqValue);
          if (delay) {
            this.transferAlarm.schedule(delay * 1e3);
          }
        }
      }
      abort() {
        this.ctrl &= ~BUSY;
        this.transferAlarm.cancel();
      }
      readUint32(offset) {
        switch (offset) {
          case CHn_READ_ADDR:
          case CHn_AL1_READ_ADDR:
          case CHn_AL2_READ_ADDR:
          case CHn_AL3_READ_ADDR_TRIG:
            return this.readAddr;
          case CHn_WRITE_ADDR:
          case CHn_AL1_WRITE_ADDR:
          case CHn_AL2_WRITE_ADDR_TRIG:
          case CHn_AL3_WRITE_ADDR:
            return this.writeAddr;
          case CHn_TRANS_COUNT:
          case CHn_AL1_TRANS_COUNT_TRIG:
          case CHn_AL2_TRANS_COUNT:
          case CHn_AL3_TRANS_COUNT:
            return this.transCount;
          case CHn_CTRL_TRIG:
          case CHn_AL1_CTRL:
          case CHn_AL2_CTRL:
          case CHn_AL3_CTRL:
            return this.ctrl;
          case CHn_DBG_CTDREQ:
            return this.dreqCounter;
          case CHn_DBG_TCR:
            return this.transCountReload;
        }
        return 0;
      }
      writeUint32(offset, value) {
        switch (offset) {
          case CHn_READ_ADDR:
          case CHn_AL1_READ_ADDR:
          case CHn_AL2_READ_ADDR:
          case CHn_AL3_READ_ADDR_TRIG:
            this.readAddr = value;
            break;
          case CHn_WRITE_ADDR:
          case CHn_AL1_WRITE_ADDR:
          case CHn_AL2_WRITE_ADDR_TRIG:
          case CHn_AL3_WRITE_ADDR:
            this.writeAddr = value;
            break;
          case CHn_TRANS_COUNT:
          case CHn_AL1_TRANS_COUNT_TRIG:
          case CHn_AL2_TRANS_COUNT:
          case CHn_AL3_TRANS_COUNT:
            this.transCountReload = value & 268435455;
            this.transMode = value >>> 28;
            break;
          case CHn_CTRL_TRIG:
          case CHn_AL1_CTRL:
          case CHn_AL2_CTRL:
          case CHn_AL3_CTRL: {
            this.ctrl = this.ctrl & ~CHn_CTRL_TRIG_WRITE_MASK | value & CHn_CTRL_TRIG_WRITE_MASK;
            this.ctrl &= ~(value & CHn_CTRL_TRIG_WC_MASK);
            this.treqValue = this.ctrl >> TREQ_SEL_SHIFT & TREQ_SEL_MASK;
            this.chainTo = this.ctrl >> CHAIN_TO_SHIFT & CHAIN_TO_MASK;
            const ringSize = this.ctrl >> RING_SIZE_SHIFT & RING_SIZE_MASK;
            this.ringMask = ringSize ? (1 << ringSize) - 1 : 0;
            switch (this.ctrl >> DATA_SIZE_SHIFT & DATA_SIZE_MASK) {
              case 1:
                this.dataSize = 2;
                this.transferFn = this.ctrl & BSWAP ? this.transferSwap16 : this.transfer16;
                break;
              case 2:
                this.dataSize = 4;
                this.transferFn = this.ctrl & BSWAP ? this.transferSwap32 : this.transfer32;
                break;
              case 0:
              default:
                this.transferFn = this.transfer8;
                this.dataSize = 1;
            }
            if (this.ctrl & EN && this.ctrl & BUSY) {
              this.scheduleTransfer();
            }
            if (!(this.ctrl & EN)) {
              this.transferAlarm.cancel();
            }
            break;
          }
          case CHn_DBG_CTDREQ:
            this.dreqCounter = 0;
            break;
        }
        if (offset === CHn_AL3_READ_ADDR_TRIG || offset === CHn_AL2_WRITE_ADDR_TRIG || offset === CHn_AL1_TRANS_COUNT_TRIG || offset === CHn_CTRL_TRIG) {
          if (value) {
            this.start();
          } else if (this.ctrl & IRQ_QUIET) {
            this.dma.intRaw |= 1 << this.index;
            this.dma.checkInterrupts();
          }
        }
      }
      reset() {
        this.writeUint32(CHn_CTRL_TRIG, this.index << CHAIN_TO_SHIFT);
      }
    };
    exports2.RPDMAChannel = RPDMAChannel;
    var RPDMA = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, dma_irq_base) {
        super(rp2040, name);
        this.rp2040 = rp2040;
        this.dma_irq_base = dma_irq_base;
        this.channels = Array(CHANNEL_COUNT).fill(0).map((v, i) => new RPDMAChannel(this, this.rp2040, i));
        this.intRaw = 0;
        this.intEnable = [0, 0, 0, 0];
        this.intForce = [0, 0, 0, 0];
        this.timer0 = 0;
        this.timer1 = 0;
        this.timer2 = 0;
        this.timer3 = 0;
        this.dreq = Array(DREQChannel.DREQ_MAX);
      }
      intStatus(intNum) {
        return this.intRaw & this.intEnable[intNum] | this.intForce[intNum];
      }
      intNumFromOffset(offset) {
        return (offset - INTE0) / (INTE1 - INTE0) >>> 0;
      }
      readUint32(offset) {
        if (offset % DEBUG_REGISTER_START < CHANNEL_COUNT * REGISTERS_SIZE_PER_CHANNEL) {
          const channelIndex = offset % DEBUG_REGISTER_START / REGISTERS_SIZE_PER_CHANNEL >>> 0;
          return this.channels[channelIndex].readUint32(offset & (DEBUG_REGISTER_START | REGISTERS_SIZE_PER_CHANNEL - 1));
        }
        switch (offset) {
          case TIMER0:
            return this.timer0;
          case TIMER1:
            return this.timer1;
          case TIMER2:
            return this.timer2;
          case TIMER3:
            return this.timer3;
          case INTR:
            return this.intRaw;
          case INTE0:
          case INTE1:
          case INTE2:
          case INTE3:
            return this.intEnable[this.intNumFromOffset(offset)];
          case INTF0:
          case INTF1:
          case INTF2:
          case INTF3:
            return this.intForce[this.intNumFromOffset(offset)];
          case INTS0:
          case INTS1:
          case INTS2:
          case INTS3:
            return this.intStatus(this.intNumFromOffset(offset));
          case CHAN_ABORT:
            return 0;
          case N_CHANNELS:
            return this.channels.length;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset % DEBUG_REGISTER_START < CHANNEL_COUNT * REGISTERS_SIZE_PER_CHANNEL) {
          const channelIndex = offset % DEBUG_REGISTER_START / REGISTERS_SIZE_PER_CHANNEL >>> 0;
          this.channels[channelIndex].writeUint32(offset & (DEBUG_REGISTER_START | REGISTERS_SIZE_PER_CHANNEL - 1), value);
          return;
        }
        switch (offset) {
          case TIMER0:
            this.timer0 = value;
            return;
          case TIMER1:
            this.timer1 = value;
            return;
          case TIMER2:
            this.timer2 = value;
            return;
          case TIMER3:
            this.timer3 = value;
            return;
          case INTR:
          case INTS0:
          case INTS1:
          case INTS2:
          case INTS3:
            this.intRaw &= ~this.rawWriteValue;
            this.checkInterrupts();
            return;
          case INTE0:
          case INTE1:
          case INTE2:
          case INTE3:
            this.intEnable[this.intNumFromOffset(offset)] = value & 65535;
            this.checkInterrupts();
            return;
          case INTF0:
          case INTF1:
          case INTF2:
          case INTF3:
            this.intForce[this.intNumFromOffset(offset)] = value & 65535;
            this.checkInterrupts();
            return;
          case MULTI_CHAN_TRIGGER:
            for (const chan of this.channels) {
              if (value & 1 << chan.index) {
                chan.start();
              }
            }
            return;
          case CHAN_ABORT:
            for (const chan of this.channels) {
              if (value & 1 << chan.index) {
                chan.abort();
              }
            }
            return;
          default:
            super.writeUint32(offset, value);
        }
      }
      setDREQ(dreqChannel) {
        const { dreq } = this;
        if (!dreq[dreqChannel]) {
          dreq[dreqChannel] = true;
          for (const channel of this.channels) {
            if (channel.treq === dreqChannel && channel.active) {
              channel.scheduleTransfer();
            }
          }
        }
      }
      clearDREQ(dreqChannel) {
        this.dreq[dreqChannel] = false;
      }
      /**
       * Returns the number of microseconds for a cycle of the given DMA timer, or 0 if the timer is disabled.
       */
      getTimer(treq) {
        let dividend = 0, divisor = 1;
        switch (treq) {
          case TREQ.Permanent:
            dividend = 1;
            divisor = 1;
            break;
          case TREQ.Timer0:
            dividend = this.timer0 >>> 16;
            divisor = this.timer0 & 65535;
            break;
          case TREQ.Timer1:
            dividend = this.timer1 >>> 16;
            divisor = this.timer1 & 65535;
            break;
          case TREQ.Timer2:
            dividend = this.timer2 >>> 16;
            divisor = this.timer2 & 65535;
            break;
          case TREQ.Timer3:
            dividend = this.timer3 >>> 36;
            divisor = this.timer3 & 65535;
            break;
        }
        if (divisor === 0) {
          return 0;
        }
        return dividend / divisor * 1e6 / this.rp2040.clkSys;
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.dma_irq_base + 0, !!this.intStatus(0));
        this.rp2040.setInterrupt(this.dma_irq_base + 1, !!this.intStatus(1));
        this.rp2040.setInterrupt(this.dma_irq_base + 2, !!this.intStatus(2));
        this.rp2040.setInterrupt(this.dma_irq_base + 3, !!this.intStatus(3));
      }
    };
    exports2.RPDMA = RPDMA;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/io_rp2350.js
var require_io_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/io_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPIO = void 0;
    var peripheral_12 = require_peripheral();
    var GPIO_CTRL_LAST = 380;
    var INTR0 = 560;
    var PROC0_INTE0 = 584;
    var PROC0_INTF0 = 608;
    var PROC0_INTS0 = 632;
    var PROC0_INTS5 = 640;
    var RPIO = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
      }
      getPinFromOffset(offset) {
        const gpioIndex = offset >>> 3;
        return {
          gpio: this.rp2040.gpio[gpioIndex],
          isCtrl: !!(offset & 4)
        };
      }
      readUint32(offset) {
        if (offset <= GPIO_CTRL_LAST) {
          const { gpio, isCtrl } = this.getPinFromOffset(offset);
          return isCtrl ? gpio.ctrl : gpio.status;
        }
        if (offset >= INTR0 && offset <= PROC0_INTS5) {
          const startIndex = (offset - INTR0) % 24 * 8;
          const register = offset % 24 * 24;
          const { gpio } = this.rp2040;
          let result = 0;
          for (let index = 7; index >= 0; index--) {
            const pin = gpio[index + startIndex];
            if (!pin) {
              continue;
            }
            result <<= 4;
            switch (register) {
              case INTR0:
                result |= pin.irqStatus;
                break;
              case PROC0_INTE0:
                result |= pin.irqEnableMask;
                break;
              case PROC0_INTF0:
                result |= pin.irqForceMask;
                break;
              case PROC0_INTS0:
                result |= pin.irqStatus & pin.irqEnableMask | pin.irqForceMask;
                break;
            }
          }
          return result;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset <= GPIO_CTRL_LAST) {
          const { gpio, isCtrl } = this.getPinFromOffset(offset);
          if (isCtrl) {
            gpio.ctrl = value;
            gpio.checkForUpdates();
          }
          return;
        }
        if (offset >= INTR0 && offset <= PROC0_INTS5) {
          const startIndex = (offset - INTR0) % 24 * 8;
          const register = offset % 24 * 24;
          const { gpio } = this.rp2040;
          for (let index = 0; index < 8; index++) {
            const pin = gpio[index + startIndex];
            if (!pin) {
              continue;
            }
            const pinValue = value >> index * 4 & 15;
            const pinRawWriteValue = this.rawWriteValue >> index * 4 & 15;
            switch (register) {
              case INTR0:
                pin.updateIRQValue(pinRawWriteValue);
                break;
              case PROC0_INTE0:
                if (pin.irqEnableMask !== pinValue) {
                  pin.irqEnableMask = pinValue;
                  this.rp2040.updateIOInterrupt();
                }
                break;
              case PROC0_INTF0:
                if (pin.irqForceMask !== pinValue) {
                  pin.irqForceMask = pinValue;
                  this.rp2040.updateIOInterrupt();
                }
                break;
            }
          }
          return;
        }
        super.writeUint32(offset, value);
      }
    };
    exports2.RPIO = RPIO;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/pads_rp2350.js
var require_pads_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/pads_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPADS = void 0;
    var peripheral_12 = require_peripheral();
    var VOLTAGE_SELECT = 0;
    var BANK0_FIRST = 4;
    var BANK0_LAST = 192;
    var QSPI_FIRST = 4;
    var QSPI_LAST = 24;
    var RPPADS = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, bank) {
        super(rp2040, name);
        this.bank = bank;
        this.voltageSelect = 0;
        this.firstPadRegister = this.bank === "qspi" ? QSPI_FIRST : BANK0_FIRST;
        this.lastPadRegister = this.bank === "qspi" ? QSPI_LAST : BANK0_LAST;
      }
      getPinFromOffset(offset) {
        const gpioIndex = offset - this.firstPadRegister >>> 2;
        if (this.bank === "qspi") {
          return this.rp2040.qspi[gpioIndex];
        } else {
          return this.rp2040.gpio[gpioIndex];
        }
      }
      readUint32(offset) {
        if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
          const gpio = this.getPinFromOffset(offset);
          return gpio.padValue;
        }
        switch (offset) {
          case VOLTAGE_SELECT:
            return this.voltageSelect;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
          const gpio = this.getPinFromOffset(offset);
          const oldInputEnable = gpio.inputEnable;
          gpio.padValue = value;
          gpio.checkForUpdates();
          if (oldInputEnable !== gpio.inputEnable) {
            gpio.refreshInput();
          }
          return;
        }
        switch (offset) {
          case VOLTAGE_SELECT:
            this.voltageSelect = value & 1;
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPPADS = RPPADS;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/pll_rp2350.js
var require_pll_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/pll_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350PLL = void 0;
    var peripheral_12 = require_peripheral();
    var FREF = 12e6;
    var RP2350PLL = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.reg = [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, (1 << 12) + (1 << 16), 0];
        this.foutpostdiv = 1;
      }
      readUint32(offset) {
        if (offset === 0)
          return this.reg[0] | 1 << 31;
        if (offset <= 12)
          return this.reg[offset];
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        let handled = false;
        switch (offset) {
          case 0:
          case 8:
          case 12:
            this.reg[offset] = value;
            handled = true;
            break;
        }
        const refdiv = this.reg[0] & 31;
        const fbdiv = this.reg[8];
        const postdiv2 = this.reg[12] >> 12 & 7;
        const postdiv1 = this.reg[12] >> 16 & 7;
        this.foutpostdiv = FREF / refdiv * fbdiv / (postdiv1 * postdiv2);
        if (handled) {
          this.rp2040.logger.info(this.name, `PLL write ${value} to 0x${offset.toString(16)}, foutpostdiv = ${this.foutpostdiv}`);
          return;
        }
        return super.writeUint32(offset, value);
      }
    };
    exports2.RP2350PLL = RP2350PLL;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/spi.js
var require_spi = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/spi.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPSPI = void 0;
    var fifo_1 = require_fifo();
    var peripheral_12 = require_peripheral();
    var SSPCR0 = 0;
    var SSPCR1 = 4;
    var SSPDR = 8;
    var SSPSR = 12;
    var SSPCPSR = 16;
    var SSPIMSC = 20;
    var SSPRIS = 24;
    var SSPMIS = 28;
    var SSPICR = 32;
    var SSPDMACR = 36;
    var SSPPERIPHID0 = 4064;
    var SSPPERIPHID1 = 4068;
    var SSPPERIPHID2 = 4072;
    var SSPPERIPHID3 = 4076;
    var SSPPCELLID0 = 4080;
    var SSPPCELLID1 = 4084;
    var SSPPCELLID2 = 4088;
    var SSPPCELLID3 = 4092;
    var SCR_MASK = 255;
    var SCR_SHIFT = 8;
    var SPH = 1 << 7;
    var SPO = 1 << 6;
    var DSS_MASK = 15;
    var DSS_SHIFT = 0;
    var SOD = 1 << 3;
    var MS = 1 << 2;
    var SSE = 1 << 1;
    var LBM = 1 << 0;
    var BSY = 1 << 4;
    var RFF = 1 << 3;
    var RNE = 1 << 2;
    var TNF = 1 << 1;
    var TFE = 1 << 0;
    var CPSDVSR_MASK = 254;
    var TXDMAE = 1 << 1;
    var RXDMAE = 1 << 0;
    var SSPTXINTR = 1 << 3;
    var SSPRXINTR = 1 << 2;
    var SSPRTINTR = 1 << 1;
    var SSPRORINTR = 1 << 0;
    var RPSPI = class extends peripheral_12.BasePeripheral {
      get intStatus() {
        return this.intRaw & this.intEnable;
      }
      get enabled() {
        return !!(this.control1 & SSE);
      }
      /** Data size in bits: 4 to 16 bits */
      get dataBits() {
        return (this.control0 >> DSS_SHIFT & DSS_MASK) + 1;
      }
      get masterMode() {
        return !(this.control0 & MS);
      }
      get spiMode() {
        const cpol = this.control0 & SPO;
        const cpha = this.control0 & SPH;
        return cpol ? cpha ? 2 : 3 : cpha ? 1 : 0;
      }
      get clockFrequency() {
        if (!this.clockDivisor) {
          return 0;
        }
        const scr = this.control0 >> SCR_SHIFT & SCR_MASK;
        return this.rp2040.clkPeri / (this.clockDivisor * (1 + scr));
      }
      updateDMATx() {
        if (this.txFIFO.full) {
          this.rp2040.dma_clearDREQ(this.dreq.tx);
        } else {
          this.rp2040.dma_setDREQ(this.dreq.tx);
        }
      }
      updateDMARx() {
        if (this.rxFIFO.empty) {
          this.rp2040.dma_clearDREQ(this.dreq.rx);
        } else {
          this.rp2040.dma_setDREQ(this.dreq.rx);
        }
      }
      constructor(rp2040, name, irq, dreq) {
        super(rp2040, name);
        this.irq = irq;
        this.dreq = dreq;
        this.rxFIFO = new fifo_1.FIFO(8);
        this.txFIFO = new fifo_1.FIFO(8);
        this.onTransmit = () => this.completeTransmit(0);
        this.busy = false;
        this.control0 = 0;
        this.control1 = 0;
        this.dmaControl = 0;
        this.clockDivisor = 0;
        this.intRaw = 0;
        this.intEnable = 0;
        this.updateDMATx();
        this.updateDMARx();
      }
      doTX() {
        if (!this.busy && !this.txFIFO.empty) {
          const value = this.txFIFO.pull();
          this.busy = true;
          this.onTransmit(value);
          this.fifosUpdated();
        }
      }
      completeTransmit(rxValue) {
        this.busy = false;
        if (!this.rxFIFO.full) {
          this.rxFIFO.push(rxValue);
        } else {
          this.intRaw |= SSPRORINTR;
        }
        this.fifosUpdated();
        this.doTX();
      }
      checkInterrupts() {
        this.rp2040.setInterrupt(this.irq, !!this.intStatus);
      }
      fifosUpdated() {
        const prevStatus = this.intStatus;
        if (this.txFIFO.itemCount <= this.txFIFO.size / 2) {
          this.intRaw |= SSPTXINTR;
        } else {
          this.intRaw &= ~SSPTXINTR;
        }
        if (this.rxFIFO.itemCount >= this.rxFIFO.size / 2) {
          this.intRaw |= SSPRXINTR;
        } else {
          this.intRaw &= ~SSPRXINTR;
        }
        if (this.intStatus !== prevStatus) {
          this.checkInterrupts();
        }
        this.updateDMATx();
        this.updateDMARx();
      }
      readUint32(offset) {
        switch (offset) {
          case SSPCR0:
            return this.control0;
          case SSPCR1:
            return this.control1;
          case SSPDR:
            if (!this.rxFIFO.empty) {
              const value = this.rxFIFO.pull();
              this.fifosUpdated();
              return value;
            }
            return 0;
          case SSPSR:
            return (this.busy || !this.txFIFO.empty ? BSY : 0) | (this.rxFIFO.full ? RFF : 0) | (!this.rxFIFO.empty ? RNE : 0) | (!this.txFIFO.full ? TNF : 0) | (this.txFIFO.empty ? TFE : 0);
          case SSPCPSR:
            return this.clockDivisor;
          case SSPIMSC:
            return this.intEnable;
          case SSPRIS:
            return this.intRaw;
          case SSPMIS:
            return this.intStatus;
          case SSPDMACR:
            return this.dmaControl;
          case SSPPERIPHID0:
            return 34;
          case SSPPERIPHID1:
            return 16;
          case SSPPERIPHID2:
            return 52;
          case SSPPERIPHID3:
            return 0;
          case SSPPCELLID0:
            return 13;
          case SSPPCELLID1:
            return 240;
          case SSPPCELLID2:
            return 5;
          case SSPPCELLID3:
            return 177;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case SSPCR0:
            this.control0 = value;
            return;
          case SSPCR1:
            this.control1 = value;
            return;
          case SSPDR:
            if (!this.txFIFO.full) {
              this.txFIFO.push(value & (1 << this.dataBits) - 1);
              this.doTX();
              this.fifosUpdated();
            }
            return;
          case SSPCPSR:
            this.clockDivisor = value & CPSDVSR_MASK;
            return;
          case SSPIMSC:
            this.intEnable = value;
            this.checkInterrupts();
            return;
          case SSPDMACR:
            this.dmaControl = value;
            return;
          case SSPICR:
            this.intRaw &= ~(value & (SSPRTINTR | SSPRORINTR));
            this.checkInterrupts();
            return;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPSPI = RPSPI;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/syscfg_rp2350.js
var require_syscfg_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/syscfg_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350SysCfg = void 0;
    var peripheral_12 = require_peripheral();
    var RP2350SysCfg = class extends peripheral_12.BasePeripheral {
      readUint32(offset) {
        if (offset === 0)
          return 0;
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        super.writeUint32(offset, value);
      }
    };
    exports2.RP2350SysCfg = RP2350SysCfg;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/sysinfo_rp2350.js
var require_sysinfo_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/sysinfo_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350SysInfo = void 0;
    var peripheral_12 = require_peripheral();
    var CHIP_ID = 0;
    var PACKAGE_SEL = 4;
    var PLATFORM = 8;
    var GITREF_RP2350 = 20;
    var RP2350SysInfo = class extends peripheral_12.BasePeripheral {
      readUint32(offset) {
        switch (offset) {
          case CHIP_ID:
            return 536889639;
          case PACKAGE_SEL:
            return 0;
          // QFN80
          case PLATFORM:
            return 0;
          case GITREF_RP2350:
            return 1510593954;
        }
        return super.readUint32(offset);
      }
    };
    exports2.RP2350SysInfo = RP2350SysInfo;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/tbman.js
var require_tbman = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/tbman.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPTBMAN = void 0;
    var peripheral_12 = require_peripheral();
    var PLATFORM = 0;
    var ASIC = 1;
    var RPTBMAN = class extends peripheral_12.BasePeripheral {
      readUint32(offset) {
        switch (offset) {
          case PLATFORM:
            return ASIC;
          default:
            return super.readUint32(offset);
        }
      }
    };
    exports2.RPTBMAN = RPTBMAN;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/timer.js
var require_timer = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/timer.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPTimer = void 0;
    var peripheral_12 = require_peripheral();
    var TIMEHR = 8;
    var TIMELR = 12;
    var TIMERAWH = 36;
    var TIMERAWL = 40;
    var ALARM0 = 16;
    var ALARM1 = 20;
    var ALARM2 = 24;
    var ALARM3 = 28;
    var ARMED = 32;
    var PAUSE = 48;
    var ALARM_0 = 1 << 0;
    var ALARM_1 = 1 << 1;
    var ALARM_2 = 1 << 2;
    var ALARM_3 = 1 << 3;
    var RPTimerAlarm = class {
      constructor(bitValue, clockAlarm) {
        this.bitValue = bitValue;
        this.clockAlarm = clockAlarm;
        this.armed = false;
        this.targetMicros = 0;
      }
    };
    var RPTimer = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, timer_irq_base) {
        super(rp2040, name);
        this.timer_irq_base = timer_irq_base;
        this.latchedTimeHigh = 0;
        this.intRaw = 0;
        this.intEnable = 0;
        this.intForce = 0;
        this.paused = false;
        this.INTR = 0;
        this.INTE = 0;
        this.INTF = 0;
        this.INTS = 0;
        this.clock = rp2040.clock;
        switch (rp2040.identifier) {
          case "rp2040":
            this.INTR = 52;
            this.INTE = 56;
            this.INTF = 60;
            this.INTS = 64;
            break;
          case "rp2350":
            this.INTR = 60;
            this.INTE = 64;
            this.INTF = 68;
            this.INTS = 72;
            break;
          default:
            throw Error("Unknown rpchip identifier");
        }
        this.alarms = [
          new RPTimerAlarm(ALARM_0, this.clock.createAlarm(() => this.fireAlarm(0))),
          new RPTimerAlarm(ALARM_1, this.clock.createAlarm(() => this.fireAlarm(1))),
          new RPTimerAlarm(ALARM_2, this.clock.createAlarm(() => this.fireAlarm(2))),
          new RPTimerAlarm(ALARM_3, this.clock.createAlarm(() => this.fireAlarm(3)))
        ];
      }
      get intStatus() {
        return this.intRaw & this.intEnable | this.intForce;
      }
      readUint32(offset) {
        const time = this.clock.nanos / 1e3;
        switch (offset) {
          case TIMEHR:
            return this.latchedTimeHigh;
          case TIMELR:
            this.latchedTimeHigh = Math.floor(time / Math.pow(2, 32));
            return time >>> 0;
          case TIMERAWH:
            return Math.floor(time / Math.pow(2, 32));
          case TIMERAWL:
            return time >>> 0;
          case ALARM0:
            return this.alarms[0].targetMicros;
          case ALARM1:
            return this.alarms[1].targetMicros;
          case ALARM2:
            return this.alarms[2].targetMicros;
          case ALARM3:
            return this.alarms[3].targetMicros;
          case PAUSE:
            return this.paused ? 1 : 0;
          case this.INTR:
            return this.intRaw;
          case this.INTE:
            return this.intEnable;
          case this.INTF:
            return this.intForce;
          case this.INTS:
            return this.intStatus;
          case ARMED:
            return (this.alarms[0].armed ? this.alarms[0].bitValue : 0) | (this.alarms[1].armed ? this.alarms[1].bitValue : 0) | (this.alarms[2].armed ? this.alarms[2].bitValue : 0) | (this.alarms[3].armed ? this.alarms[3].bitValue : 0);
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case ALARM0:
          case ALARM1:
          case ALARM2:
          case ALARM3: {
            const alarmIndex = (offset - ALARM0) / 4;
            const alarm = this.alarms[alarmIndex];
            const deltaMicros = value - this.clock.nanos / 1e3 >>> 0;
            alarm.armed = true;
            alarm.targetMicros = value;
            alarm.clockAlarm.schedule(deltaMicros * 1e3);
            break;
          }
          case ARMED:
            for (const alarm of this.alarms) {
              if (this.rawWriteValue & alarm.bitValue) {
                this.disarmAlarm(alarm);
              }
            }
            break;
          case PAUSE:
            this.paused = !!(value & 1);
            if (this.paused) {
              this.warn("Unimplemented Timer Pause");
            }
            break;
          case this.INTR:
            this.intRaw &= ~this.rawWriteValue;
            this.checkInterrupts();
            break;
          case this.INTE:
            this.intEnable = value & 15;
            this.checkInterrupts();
            break;
          case this.INTF:
            this.intForce = value & 15;
            this.checkInterrupts();
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
      fireAlarm(index) {
        const alarm = this.alarms[index];
        this.disarmAlarm(alarm);
        this.intRaw |= alarm.bitValue;
        this.checkInterrupts();
      }
      checkInterrupts() {
        const { intStatus } = this;
        for (let i = 0; i < this.alarms.length; i++) {
          this.rp2040.setInterrupt(this.timer_irq_base + i, !!(intStatus & 1 << i));
        }
      }
      disarmAlarm(alarm) {
        alarm.clockAlarm.cancel();
        alarm.armed = false;
      }
    };
    exports2.RPTimer = RPTimer;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/uart.js
var require_uart = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/uart.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPUART = void 0;
    var fifo_1 = require_fifo();
    var peripheral_12 = require_peripheral();
    var UARTDR = 0;
    var UARTFR = 24;
    var UARTIBRD = 36;
    var UARTFBRD = 40;
    var UARTLCR_H = 44;
    var UARTCR = 48;
    var UARTIMSC = 56;
    var UARTIRIS = 60;
    var UARTIMIS = 64;
    var UARTICR = 68;
    var UARTPERIPHID0 = 4064;
    var UARTPERIPHID1 = 4068;
    var UARTPERIPHID2 = 4072;
    var UARTPERIPHID3 = 4076;
    var UARTPCELLID0 = 4080;
    var UARTPCELLID1 = 4084;
    var UARTPCELLID2 = 4088;
    var UARTPCELLID3 = 4092;
    var TXFE = 1 << 7;
    var RXFF = 1 << 6;
    var RXFE = 1 << 4;
    var FEN = 1 << 4;
    var RXE = 1 << 9;
    var TXE = 1 << 8;
    var UARTEN = 1 << 0;
    var UARTTXINTR = 1 << 5;
    var UARTRXINTR = 1 << 4;
    var RPUART = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name, irq, dreq) {
        super(rp2040, name);
        this.irq = irq;
        this.dreq = dreq;
        this.ctrlRegister = RXE | TXE;
        this.lineCtrlRegister = 0;
        this.rxFIFO = new fifo_1.FIFO(32);
        this.interruptMask = 0;
        this.interruptStatus = 0;
        this.intDivisor = 0;
        this.fracDivisor = 0;
      }
      get enabled() {
        return !!(this.ctrlRegister & UARTEN);
      }
      get txEnabled() {
        return !!(this.ctrlRegister & TXE);
      }
      get rxEnabled() {
        return !!(this.ctrlRegister & RXE);
      }
      get fifosEnabled() {
        return !!(this.lineCtrlRegister & FEN);
      }
      /**
       * Number of bits per UART character
       */
      get wordLength() {
        switch (this.lineCtrlRegister >>> 5 & 3) {
          case 0:
            return 5;
          case 1:
            return 6;
          case 2:
            return 7;
          case 3:
            return 8;
        }
      }
      get baudDivider() {
        return this.intDivisor + this.fracDivisor / 64;
      }
      get baudRate() {
        return Math.round(this.rp2040.clkPeri / (this.baudDivider * 16));
      }
      get flags() {
        return (this.rxFIFO.full ? RXFF : 0) | (this.rxFIFO.empty ? RXFE : 0) | TXFE;
      }
      checkInterrupts() {
        this.interruptStatus |= UARTTXINTR;
        this.rp2040.setInterrupt(this.irq, !!(this.interruptStatus & this.interruptMask));
      }
      feedByte(value) {
        this.rxFIFO.push(value);
        this.interruptStatus |= UARTRXINTR;
        this.checkInterrupts();
      }
      readUint32(offset) {
        switch (offset) {
          case UARTDR: {
            const value = this.rxFIFO.pull();
            if (!this.rxFIFO.empty) {
              this.interruptStatus |= UARTRXINTR;
            } else {
              this.interruptStatus &= ~UARTRXINTR;
            }
            this.checkInterrupts();
            return value;
          }
          case UARTFR:
            return this.flags;
          case UARTIBRD:
            return this.intDivisor;
          case UARTFBRD:
            return this.fracDivisor;
          case UARTLCR_H:
            return this.lineCtrlRegister;
          case UARTCR:
            return this.ctrlRegister;
          case UARTIMSC:
            return this.interruptMask;
          case UARTIRIS:
            return this.interruptStatus;
          case UARTIMIS:
            return this.interruptStatus & this.interruptMask;
          case UARTPERIPHID0:
            return 17;
          case UARTPERIPHID1:
            return 16;
          case UARTPERIPHID2:
            return 52;
          case UARTPERIPHID3:
            return 0;
          case UARTPCELLID0:
            return 13;
          case UARTPCELLID1:
            return 240;
          case UARTPCELLID2:
            return 5;
          case UARTPCELLID3:
            return 177;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        var _a, _b, _c;
        switch (offset) {
          case UARTDR:
            (_a = this.onByte) === null || _a === void 0 ? void 0 : _a.call(this, value & 255);
            break;
          case UARTIBRD:
            this.intDivisor = value & 65535;
            (_b = this.onBaudRateChange) === null || _b === void 0 ? void 0 : _b.call(this, this.baudRate);
            break;
          case UARTFBRD:
            this.fracDivisor = value & 63;
            (_c = this.onBaudRateChange) === null || _c === void 0 ? void 0 : _c.call(this, this.baudRate);
            break;
          case UARTLCR_H:
            this.lineCtrlRegister = value;
            break;
          case UARTCR:
            this.ctrlRegister = value;
            if (this.enabled) {
              this.rp2040.dma_setDREQ(this.dreq.tx);
            } else {
              this.rp2040.dma_clearDREQ(this.dreq.tx);
            }
            break;
          case UARTIMSC:
            this.interruptMask = value & 2047;
            this.checkInterrupts();
            break;
          case UARTICR:
            this.interruptStatus &= ~this.rawWriteValue;
            this.checkInterrupts();
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPUART = RPUART;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/xip_rp2350.js
var require_xip_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/xip_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPXIP = exports2.RPXIPQMI = void 0;
    var peripheral_12 = require_peripheral();
    var QMI_DIRECT_CSR = 0;
    var QMI_DIRECT_TX = 4;
    var QMI_DIRECT_RX = 8;
    var DIRECT_CSR_RESET = 25165824;
    var DIRECT_CSR_BUSY = 1 << 1;
    var DIRECT_CSR_TXEMPTY = 1 << 11;
    var DIRECT_CSR_TXFULL = 1 << 10;
    var DIRECT_CSR_RXEMPTY = 1 << 16;
    var DIRECT_CSR_RXFULL = 1 << 17;
    var DIRECT_CSR_EN = 1 << 0;
    var RPXIPQMI = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.directCsr = DIRECT_CSR_RESET;
        this.directCsrEn = false;
      }
      readUint32(offset) {
        if (offset === QMI_DIRECT_CSR) {
          return (this.directCsr | (this.directCsrEn ? DIRECT_CSR_EN : 0) | DIRECT_CSR_TXEMPTY | DIRECT_CSR_RXEMPTY) >>> 0;
        }
        if (offset === QMI_DIRECT_RX) {
          return 0;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        if (offset === QMI_DIRECT_CSR) {
          this.directCsr = value & ~DIRECT_CSR_BUSY;
          this.directCsrEn = !!(value & DIRECT_CSR_EN);
          return;
        }
        if (offset === QMI_DIRECT_TX) {
          return;
        }
        super.writeUint32(offset, value);
      }
    };
    exports2.RPXIPQMI = RPXIPQMI;
    var RPXIP = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.regs = new Uint32Array(1024);
      }
      readUint32(offset) {
        super.readUint32(offset);
        return this.regs[offset];
      }
      writeUint32(offset, value) {
        super.writeUint32(offset, value);
        this.regs[offset] = value;
      }
    };
    exports2.RPXIP = RPXIP;
  }
});

// node_modules/rp2350js/dist/cjs/utils/bit.js
var require_bit = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/bit.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.bit = bit;
    exports2.s32 = s32;
    exports2.u32 = u32;
    function bit(n) {
      return 1 << n;
    }
    function s32(n) {
      return n | 0;
    }
    function u32(n) {
      return n >>> 0;
    }
  }
});

// node_modules/rp2350js/dist/cjs/interpolator.js
var require_interpolator = __commonJS({
  "node_modules/rp2350js/dist/cjs/interpolator.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.Interpolator = exports2.InterpolatorConfig = void 0;
    var bit_1 = require_bit();
    var InterpolatorConfig = class {
      constructor(value) {
        this.shift = 0;
        this.maskLSB = 0;
        this.maskMSB = 0;
        this.signed = false;
        this.crossInput = false;
        this.crossResult = false;
        this.addRaw = false;
        this.forceMSB = 0;
        this.blend = false;
        this.clamp = false;
        this.overf0 = false;
        this.overf1 = false;
        this.overf = false;
        this.shift = value >>> 0 & 31;
        this.maskLSB = value >>> 5 & 31;
        this.maskMSB = value >>> 10 & 31;
        this.signed = Boolean(value >>> 15 & 1);
        this.crossInput = Boolean(value >>> 16 & 1);
        this.crossResult = Boolean(value >>> 17 & 1);
        this.addRaw = Boolean(value >>> 18 & 1);
        this.forceMSB = value >>> 19 & 3;
        this.blend = Boolean(value >>> 21 & 1);
        this.clamp = Boolean(value >>> 22 & 1);
        this.overf0 = Boolean(value >>> 23 & 1);
        this.overf1 = Boolean(value >>> 24 & 1);
        this.overf = Boolean(value >>> 25 & 1);
      }
      toUint32() {
        return (this.shift & 31) << 0 | (this.maskLSB & 31) << 5 | (this.maskMSB & 31) << 10 | (Number(this.signed) & 1) << 15 | (Number(this.crossInput) & 1) << 16 | (Number(this.crossResult) & 1) << 17 | (Number(this.addRaw) & 1) << 18 | (this.forceMSB & 3) << 19 | (Number(this.blend) & 1) << 21 | (Number(this.clamp) & 1) << 22 | (Number(this.overf0) & 1) << 23 | (Number(this.overf1) & 1) << 24 | (Number(this.overf) & 1) << 25;
      }
    };
    exports2.InterpolatorConfig = InterpolatorConfig;
    var Interpolator = class {
      constructor(index) {
        this.index = index;
        this.accum0 = 0;
        this.accum1 = 0;
        this.base0 = 0;
        this.base1 = 0;
        this.base2 = 0;
        this.ctrl0 = 0;
        this.ctrl1 = 0;
        this.result0 = 0;
        this.result1 = 0;
        this.result2 = 0;
        this.smresult0 = 0;
        this.smresult1 = 0;
        this.update();
      }
      update() {
        const N = this.index;
        const ctrl0 = new InterpolatorConfig(this.ctrl0);
        const ctrl1 = new InterpolatorConfig(this.ctrl1);
        const do_clamp = ctrl0.clamp && N == 1;
        const do_blend = ctrl0.blend && N == 0;
        ctrl0.clamp = do_clamp;
        ctrl0.blend = do_blend;
        ctrl1.clamp = false;
        ctrl1.blend = false;
        ctrl1.overf0 = false;
        ctrl1.overf1 = false;
        ctrl1.overf = false;
        const input0 = (0, bit_1.s32)(ctrl0.crossInput ? this.accum1 : this.accum0);
        const input1 = (0, bit_1.s32)(ctrl1.crossInput ? this.accum0 : this.accum1);
        const msbmask0 = ctrl0.maskMSB == 31 ? 4294967295 : (1 << ctrl0.maskMSB + 1) - 1;
        const msbmask1 = ctrl1.maskMSB == 31 ? 4294967295 : (1 << ctrl1.maskMSB + 1) - 1;
        const mask0 = msbmask0 & ~((1 << ctrl0.maskLSB) - 1);
        const mask1 = msbmask1 & ~((1 << ctrl1.maskLSB) - 1);
        const uresult0 = input0 >>> ctrl0.shift & mask0;
        const uresult1 = input1 >>> ctrl1.shift & mask1;
        const overf0 = Boolean(input0 >>> ctrl0.shift & ~msbmask0);
        const overf1 = Boolean(input1 >>> ctrl1.shift & ~msbmask1);
        const overf = overf0 || overf1;
        const sextmask0 = uresult0 & 1 << ctrl0.maskMSB ? -1 << ctrl0.maskMSB : 0;
        const sextmask1 = uresult1 & 1 << ctrl1.maskMSB ? -1 << ctrl1.maskMSB : 0;
        const sresult0 = uresult0 | sextmask0;
        const sresult1 = uresult1 | sextmask1;
        const result0 = ctrl0.signed ? sresult0 : uresult0;
        const result1 = ctrl1.signed ? sresult1 : uresult1;
        const addresult0 = this.base0 + (ctrl0.addRaw ? input0 : result0);
        const addresult1 = this.base1 + (ctrl1.addRaw ? input1 : result1);
        const addresult2 = this.base2 + result0 + (do_blend ? 0 : result1);
        const uclamp0 = (0, bit_1.u32)(result0) < (0, bit_1.u32)(this.base0) ? this.base0 : (0, bit_1.u32)(result0) > (0, bit_1.u32)(this.base1) ? this.base1 : result0;
        const sclamp0 = (0, bit_1.s32)(result0) < (0, bit_1.s32)(this.base0) ? this.base0 : (0, bit_1.s32)(result0) > (0, bit_1.s32)(this.base1) ? this.base1 : result0;
        const clamp0 = ctrl0.signed ? sclamp0 : uclamp0;
        const alpha1 = result1 & 255;
        const ublend1 = (0, bit_1.u32)(this.base0) + (Math.floor(alpha1 * ((0, bit_1.u32)(this.base1) - (0, bit_1.u32)(this.base0)) / 256) | 0);
        const sblend1 = (0, bit_1.s32)(this.base0) + (Math.floor(alpha1 * ((0, bit_1.s32)(this.base1) - (0, bit_1.s32)(this.base0)) / 256) | 0);
        const blend1 = ctrl1.signed ? sblend1 : ublend1;
        this.smresult0 = (0, bit_1.u32)(result0);
        this.smresult1 = (0, bit_1.u32)(result1);
        this.result0 = (0, bit_1.u32)(do_blend ? alpha1 : (do_clamp ? clamp0 : addresult0) | ctrl0.forceMSB << 28);
        this.result1 = (0, bit_1.u32)((do_blend ? blend1 : addresult1) | ctrl0.forceMSB << 28);
        this.result2 = (0, bit_1.u32)(addresult2);
        ctrl0.overf0 = overf0;
        ctrl0.overf1 = overf1;
        ctrl0.overf = overf;
        this.ctrl0 = ctrl0.toUint32();
        this.ctrl1 = ctrl1.toUint32();
      }
      writeback() {
        const ctrl0 = new InterpolatorConfig(this.ctrl0);
        const ctrl1 = new InterpolatorConfig(this.ctrl1);
        this.accum0 = (0, bit_1.u32)(ctrl0.crossResult ? this.result1 : this.result0);
        this.accum1 = (0, bit_1.u32)(ctrl1.crossResult ? this.result0 : this.result1);
        this.update();
      }
      setBase01(value) {
        const N = this.index;
        const ctrl0 = new InterpolatorConfig(this.ctrl0);
        const ctrl1 = new InterpolatorConfig(this.ctrl1);
        const do_blend = ctrl0.blend && N == 0;
        const input0 = value & 65535;
        const input1 = value >>> 16 & 65535;
        const sextmask0 = input0 & 1 << 15 ? -1 << 15 : 0;
        const sextmask1 = input1 & 1 << 15 ? -1 << 15 : 0;
        const base0 = (do_blend ? ctrl1.signed : ctrl0.signed) ? input0 | sextmask0 : input0;
        const base1 = ctrl1.signed ? input1 | sextmask1 : input1;
        this.base0 = (0, bit_1.u32)(base0);
        this.base1 = (0, bit_1.u32)(base1);
        this.update();
      }
    };
    exports2.Interpolator = Interpolator;
  }
});

// node_modules/rp2350js/dist/cjs/sio-core.js
var require_sio_core = __commonJS({
  "node_modules/rp2350js/dist/cjs/sio-core.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPSIOCore = void 0;
    var interpolator_1 = require_interpolator();
    var DIV_UDIVIDEND = 96;
    var DIV_UDIVISOR = 100;
    var DIV_SDIVIDEND = 104;
    var DIV_SDIVISOR = 108;
    var DIV_QUOTIENT = 112;
    var DIV_REMAINDER = 116;
    var DIV_CSR = 120;
    var INTERP0_ACCUM0 = 128;
    var INTERP0_ACCUM1 = 132;
    var INTERP0_BASE0 = 136;
    var INTERP0_BASE1 = 140;
    var INTERP0_BASE2 = 144;
    var INTERP0_POP_LANE0 = 148;
    var INTERP0_POP_LANE1 = 152;
    var INTERP0_POP_FULL = 156;
    var INTERP0_PEEK_LANE0 = 160;
    var INTERP0_PEEK_LANE1 = 164;
    var INTERP0_PEEK_FULL = 168;
    var INTERP0_CTRL_LANE0 = 172;
    var INTERP0_CTRL_LANE1 = 176;
    var INTERP0_ACCUM0_ADD = 180;
    var INTERP0_ACCUM1_ADD = 184;
    var INTERP0_BASE_1AND0 = 188;
    var INTERP1_ACCUM0 = 192;
    var INTERP1_ACCUM1 = 196;
    var INTERP1_BASE0 = 200;
    var INTERP1_BASE1 = 204;
    var INTERP1_BASE2 = 208;
    var INTERP1_POP_LANE0 = 212;
    var INTERP1_POP_LANE1 = 216;
    var INTERP1_POP_FULL = 220;
    var INTERP1_PEEK_LANE0 = 224;
    var INTERP1_PEEK_LANE1 = 228;
    var INTERP1_PEEK_FULL = 232;
    var INTERP1_CTRL_LANE0 = 236;
    var INTERP1_CTRL_LANE1 = 240;
    var INTERP1_ACCUM0_ADD = 244;
    var INTERP1_ACCUM1_ADD = 248;
    var INTERP1_BASE_1AND0 = 252;
    var FIFO_ST_VLD_BITS = 1;
    var FIFO_ST_RDY_BITS = 2;
    var FIFO_ST_WOF_BITS = 4;
    var FIFO_ST_ROE_BITS = 8;
    var FIFO_ST = 80;
    var FIFO_WR = 84;
    var FIFO_RD = 88;
    var RPSIOCore = class {
      constructor(rp2040, rxFIFO, txFIFO, sio_interrupt, sio_interrupt_other_core, cpuCore, cpuCoreOther) {
        this.rp2040 = rp2040;
        this.rxFIFO = rxFIFO;
        this.txFIFO = txFIFO;
        this.sio_interrupt = sio_interrupt;
        this.sio_interrupt_other_core = sio_interrupt_other_core;
        this.cpuCore = cpuCore;
        this.cpuCoreOther = cpuCoreOther;
        this.divDividend = 0;
        this.divDivisor = 1;
        this.divQuotient = 0;
        this.divRemainder = 0;
        this.divCSR = 0;
        this.interp0 = new interpolator_1.Interpolator(0);
        this.interp1 = new interpolator_1.Interpolator(1);
        this.ROE = false;
        this.WOF = false;
      }
      readUint32(offset) {
        switch (offset) {
          case DIV_UDIVIDEND:
            return this.divDividend;
          case DIV_SDIVIDEND:
            return this.divDividend;
          case DIV_UDIVISOR:
            return this.divDivisor;
          case DIV_SDIVISOR:
            return this.divDivisor;
          case DIV_QUOTIENT:
            this.divCSR &= ~2;
            return this.divQuotient;
          case DIV_REMAINDER:
            return this.divRemainder;
          case DIV_CSR:
            return this.divCSR;
          case INTERP0_ACCUM0:
            return this.interp0.accum0;
          case INTERP0_ACCUM1:
            return this.interp0.accum1;
          case INTERP0_BASE0:
            return this.interp0.base0;
          case INTERP0_BASE1:
            return this.interp0.base1;
          case INTERP0_BASE2:
            return this.interp0.base2;
          case INTERP0_CTRL_LANE0:
            return this.interp0.ctrl0;
          case INTERP0_CTRL_LANE1:
            return this.interp0.ctrl1;
          case INTERP0_PEEK_LANE0:
            return this.interp0.result0;
          case INTERP0_PEEK_LANE1:
            return this.interp0.result1;
          case INTERP0_PEEK_FULL:
            return this.interp0.result2;
          case INTERP0_POP_LANE0: {
            const value = this.interp0.result0;
            this.interp0.writeback();
            return value;
          }
          case INTERP0_POP_LANE1: {
            const value = this.interp0.result1;
            this.interp0.writeback();
            return value;
          }
          case INTERP0_POP_FULL: {
            const value = this.interp0.result2;
            this.interp0.writeback();
            return value;
          }
          case INTERP0_ACCUM0_ADD:
            return this.interp0.smresult0;
          case INTERP0_ACCUM1_ADD:
            return this.interp0.smresult1;
          case INTERP1_ACCUM0:
            return this.interp1.accum0;
          case INTERP1_ACCUM1:
            return this.interp1.accum1;
          case INTERP1_BASE0:
            return this.interp1.base0;
          case INTERP1_BASE1:
            return this.interp1.base1;
          case INTERP1_BASE2:
            return this.interp1.base2;
          case INTERP1_CTRL_LANE0:
            return this.interp1.ctrl0;
          case INTERP1_CTRL_LANE1:
            return this.interp1.ctrl1;
          case INTERP1_PEEK_LANE0:
            return this.interp1.result0;
          case INTERP1_PEEK_LANE1:
            return this.interp1.result1;
          case INTERP1_PEEK_FULL:
            return this.interp1.result2;
          case INTERP1_POP_LANE0: {
            const value = this.interp1.result0;
            this.interp1.writeback();
            return value;
          }
          case INTERP1_POP_LANE1: {
            const value = this.interp1.result1;
            this.interp1.writeback();
            return value;
          }
          case INTERP1_POP_FULL: {
            const value = this.interp1.result2;
            this.interp1.writeback();
            return value;
          }
          case INTERP1_ACCUM0_ADD:
            return this.interp1.smresult0;
          case INTERP1_ACCUM1_ADD:
            return this.interp1.smresult1;
          case FIFO_ST: {
            let value = 0;
            if (!this.rxFIFO.empty) {
              value |= FIFO_ST_VLD_BITS;
            }
            if (!this.txFIFO.full) {
              value |= FIFO_ST_RDY_BITS;
            }
            if (this.WOF) {
              value |= FIFO_ST_WOF_BITS;
            }
            if (this.ROE) {
              value |= FIFO_ST_ROE_BITS;
            }
            return value;
          }
          case FIFO_RD:
            if (this.rxFIFO.empty) {
              this.ROE = true;
              this.rp2040.setInterruptCore(this.sio_interrupt, true, this.cpuCore);
              return 0;
            }
            return this.rxFIFO.pull();
          default:
            console.warn(`Read from invalid SIO address: ${offset.toString(16)} (${this.cpuCore})`);
            return 4294967295;
        }
      }
      writeUint32(offset, value) {
        switch (offset) {
          case DIV_UDIVIDEND:
            this.divDividend = value;
            this.updateHardwareDivider(false);
            break;
          case DIV_SDIVIDEND:
            this.divDividend = value;
            this.updateHardwareDivider(true);
            break;
          case DIV_UDIVISOR:
            this.divDivisor = value;
            this.updateHardwareDivider(false);
            break;
          case DIV_SDIVISOR:
            this.divDivisor = value;
            this.updateHardwareDivider(true);
            break;
          case DIV_QUOTIENT:
            this.divQuotient = value;
            this.divCSR = 3;
            break;
          case DIV_REMAINDER:
            this.divRemainder = value;
            this.divCSR = 3;
            break;
          case INTERP0_ACCUM0:
            this.interp0.accum0 = value;
            this.interp0.update();
            break;
          case INTERP0_ACCUM1:
            this.interp0.accum1 = value;
            this.interp0.update();
            break;
          case INTERP0_BASE0:
            this.interp0.base0 = value;
            this.interp0.update();
            break;
          case INTERP0_BASE1:
            this.interp0.base1 = value;
            this.interp0.update();
            break;
          case INTERP0_BASE2:
            this.interp0.base2 = value;
            this.interp0.update();
            break;
          case INTERP0_CTRL_LANE0:
            this.interp0.ctrl0 = value;
            this.interp0.update();
            break;
          case INTERP0_CTRL_LANE1:
            this.interp0.ctrl1 = value;
            this.interp0.update();
            break;
          case INTERP0_ACCUM0_ADD:
            this.interp0.accum0 += value;
            this.interp0.update();
            break;
          case INTERP0_ACCUM1_ADD:
            this.interp0.accum1 += value;
            this.interp0.update();
            break;
          case INTERP0_BASE_1AND0:
            this.interp0.setBase01(value);
            break;
          case INTERP1_ACCUM0:
            this.interp1.accum0 = value;
            this.interp1.update();
            break;
          case INTERP1_ACCUM1:
            this.interp1.accum1 = value;
            this.interp1.update();
            break;
          case INTERP1_BASE0:
            this.interp1.base0 = value;
            this.interp1.update();
            break;
          case INTERP1_BASE1:
            this.interp1.base1 = value;
            this.interp1.update();
            break;
          case INTERP1_BASE2:
            this.interp1.base2 = value;
            this.interp1.update();
            break;
          case INTERP1_CTRL_LANE0:
            this.interp1.ctrl0 = value;
            this.interp1.update();
            break;
          case INTERP1_CTRL_LANE1:
            this.interp1.ctrl1 = value;
            this.interp1.update();
            break;
          case INTERP1_ACCUM0_ADD:
            this.interp1.accum0 += value;
            this.interp1.update();
            break;
          case INTERP1_ACCUM1_ADD:
            this.interp1.accum1 += value;
            this.interp1.update();
            break;
          case INTERP1_BASE_1AND0:
            this.interp1.setBase01(value);
            break;
          case FIFO_ST:
            if (value | FIFO_ST_WOF_BITS) {
              this.WOF = false;
            }
            if (value | FIFO_ST_ROE_BITS) {
              this.ROE = false;
            }
            if (!this.WOF && !this.ROE && this.rxFIFO.empty) {
              this.rp2040.setInterruptCore(this.sio_interrupt, false, this.cpuCore);
            }
            break;
          case FIFO_WR:
            if (this.txFIFO.full) {
              this.WOF = true;
              this.rp2040.setInterruptCore(this.sio_interrupt, true, this.cpuCore);
            } else {
              this.txFIFO.push(value);
              this.rp2040.setInterruptCore(this.sio_interrupt_other_core, true, this.cpuCoreOther);
            }
            break;
          default:
            console.warn(`Write to invalid SIO address: ${offset.toString(16)}, value=${value.toString(16)} (${this.cpuCore})`);
            break;
        }
      }
      updateHardwareDivider(signed) {
        if (this.divDivisor == 0) {
          this.divQuotient = this.divDividend > 0 ? -1 : 1;
          this.divRemainder = this.divDividend;
        } else {
          if (signed) {
            this.divQuotient = (this.divDividend | 0) / (this.divDivisor | 0);
            this.divRemainder = (this.divDividend | 0) % (this.divDivisor | 0);
          } else {
            this.divQuotient = (this.divDividend >>> 0) / (this.divDivisor >>> 0);
            this.divRemainder = (this.divDividend >>> 0) % (this.divDivisor >>> 0);
          }
        }
        this.divCSR = 3;
        this.rp2040.core[this.cpuCore].cycles += 8;
      }
    };
    exports2.RPSIOCore = RPSIOCore;
  }
});

// node_modules/rp2350js/dist/cjs/sio_rp2350.js
var require_sio_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/sio_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPSIO = void 0;
    var sio_core_1 = require_sio_core();
    var fifo_1 = require_fifo();
    var timer32_1 = require_timer32();
    var CPUID = 0;
    var MTIME_CTRL = 420;
    var MTIME = 432;
    var MTIMEH = 436;
    var MTIMECMP = 440;
    var MTIMECMPH = 444;
    var MTIME_CTRL_EN = 1 << 0;
    var MTIME_FREQUENCY = 1e6;
    var GPIO_IN = 4;
    var GPIO_HI_IN = 8;
    var GPIO_OUT = 16;
    var GPIO_OUT_SET = 24;
    var GPIO_OUT_CLR = 32;
    var GPIO_OUT_XOR = 40;
    var GPIO_OE = 48;
    var GPIO_OE_SET = 56;
    var GPIO_OE_CLR = 64;
    var GPIO_OE_XOR = 72;
    var GPIO_HI_OUT = 20;
    var GPIO_HI_OUT_SET = 28;
    var GPIO_HI_OUT_CLR = 36;
    var GPIO_HI_OUT_XOR = 44;
    var GPIO_HI_OE = 52;
    var GPIO_HI_OE_SET = 60;
    var GPIO_HI_OE_CLR = 68;
    var GPIO_HI_OE_XOR = 76;
    var GPIO_MASK = 1073741823;
    var SPINLOCK_ST = 92;
    var SPINLOCK0 = 256;
    var SPINLOCK31 = 380;
    var RPSIO = class {
      constructor(rp2040, sio_proc0_irq, sio_proc1_irq, sio_mtimecmp_irq = sio_proc0_irq) {
        this.rp2040 = rp2040;
        this.sio_proc0_irq = sio_proc0_irq;
        this.sio_proc1_irq = sio_proc1_irq;
        this.sio_mtimecmp_irq = sio_mtimecmp_irq;
        this.gpioValue = 0;
        this.gpioOutputEnable = 0;
        this.gpioHiValue = 0;
        this.gpioHiOutputEnable = 0;
        this.spinLock = 0;
        this.mtimeCtrl = 13;
        this.mtimecmpHigh = [0, 0];
        const rxFIFO = new fifo_1.FIFO(8);
        const txFIFO = new fifo_1.FIFO(8);
        this.sioCore = [
          new sio_core_1.RPSIOCore(rp2040, rxFIFO, txFIFO, sio_proc0_irq, sio_proc1_irq, 0, 1),
          new sio_core_1.RPSIOCore(rp2040, txFIFO, rxFIFO, sio_proc1_irq, sio_proc0_irq, 1, 0)
        ];
        this.mtimeTimer = new timer32_1.Timer32("SIO_mtime", rp2040.clock, MTIME_FREQUENCY);
        this.mtimeTimer.mode = timer32_1.TimerMode.Increment;
        this.mtimecmpAlarm = [0, 1].map((core) => {
          const alarm = new timer32_1.Timer32PeriodicAlarm(`SIO_mtimecmp_core${core}`, this.mtimeTimer, () => {
            this.rp2040.setInterruptCore(sio_mtimecmp_irq, true, core);
          });
          alarm.target = 4294967295;
          alarm.enable = true;
          return alarm;
        });
      }
      readUint32(offset, cpuCore) {
        if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
          const bitIndexMask = 1 << (offset - SPINLOCK0) / 4;
          if (this.spinLock & bitIndexMask) {
            return 0;
          } else {
            this.spinLock |= bitIndexMask;
            return bitIndexMask;
          }
        }
        switch (offset) {
          case GPIO_IN:
            return this.rp2040.gpioValues(0);
          case GPIO_HI_IN: {
            const { qspi } = this.rp2040;
            let result = 0;
            for (let qspiIndex = 0; qspiIndex < qspi.length; qspiIndex++) {
              if (qspi[qspiIndex].inputValue) {
                result |= 1 << qspiIndex;
              }
            }
            result <<= 26;
            result |= this.rp2040.gpioValues(32);
            return result;
          }
          case GPIO_OUT:
            return this.gpioValue;
          case GPIO_OE:
            return this.gpioOutputEnable;
          case GPIO_HI_OUT:
            return this.gpioHiValue;
          case GPIO_HI_OE:
            return this.gpioHiOutputEnable;
          case GPIO_OUT_SET:
          case GPIO_OUT_CLR:
          case GPIO_OUT_XOR:
          case GPIO_OE_SET:
          case GPIO_OE_CLR:
          case GPIO_OE_XOR:
          case GPIO_HI_OUT_SET:
          case GPIO_HI_OUT_CLR:
          case GPIO_HI_OUT_XOR:
          case GPIO_HI_OE_SET:
          case GPIO_HI_OE_CLR:
          case GPIO_HI_OE_XOR:
            return 0;
          // TODO verify with silicone
          case CPUID:
            return cpuCore;
          case SPINLOCK_ST:
            return this.spinLock;
          case MTIME_CTRL:
            return this.mtimeCtrl;
          case MTIME:
            return this.mtimeTimer.counter >>> 0;
          case MTIMEH:
            return 0;
          // approximation: mtime never wraps past 32 bits in practice
          case MTIMECMP:
            return this.mtimecmpAlarm[cpuCore].target >>> 0;
          case MTIMECMPH:
            return this.mtimecmpHigh[cpuCore];
        }
        return this.sioCore[cpuCore].readUint32(offset);
      }
      writeUint32(offset, value, cpuCore) {
        if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
          const bitIndexMask = ~(1 << (offset - SPINLOCK0) / 4);
          this.spinLock &= bitIndexMask;
          return;
        }
        const prevGpioValue = this.gpioValue;
        const prevGpioOutputEnable = this.gpioOutputEnable;
        const prevGpioHiValue = this.gpioHiValue;
        const prevGpioHiOutputEnable = this.gpioHiOutputEnable;
        switch (offset) {
          case GPIO_OUT:
            this.gpioValue = value & GPIO_MASK;
            break;
          case GPIO_OUT_SET:
            this.gpioValue |= value & GPIO_MASK;
            break;
          case GPIO_OUT_CLR:
            this.gpioValue &= ~value;
            break;
          case GPIO_OUT_XOR:
            this.gpioValue ^= value & GPIO_MASK;
            break;
          case GPIO_OE:
            this.gpioOutputEnable = value & GPIO_MASK;
            break;
          case GPIO_OE_SET:
            this.gpioOutputEnable |= value & GPIO_MASK;
            break;
          case GPIO_OE_CLR:
            this.gpioOutputEnable &= ~value;
            break;
          case GPIO_OE_XOR:
            this.gpioOutputEnable ^= value & GPIO_MASK;
            break;
          case GPIO_HI_OUT:
            this.gpioHiValue = value & GPIO_MASK;
            break;
          case GPIO_HI_OUT_SET:
            this.gpioHiValue |= value & GPIO_MASK;
            break;
          case GPIO_HI_OUT_CLR:
            this.gpioHiValue &= ~value;
            break;
          case GPIO_HI_OUT_XOR:
            this.gpioHiValue ^= value & GPIO_MASK;
            break;
          case GPIO_HI_OE:
            this.gpioHiOutputEnable = value & GPIO_MASK;
            break;
          case GPIO_HI_OE_SET:
            this.gpioHiOutputEnable |= value & GPIO_MASK;
            break;
          case GPIO_HI_OE_CLR:
            this.gpioHiOutputEnable &= ~value;
            break;
          case GPIO_HI_OE_XOR:
            this.gpioHiOutputEnable ^= value & GPIO_MASK;
            break;
          case MTIME_CTRL:
            this.mtimeCtrl = value;
            this.mtimeTimer.enable = !!(value & MTIME_CTRL_EN);
            break;
          case MTIME:
            this.mtimeTimer.set(value >>> 0);
            break;
          case MTIMEH:
            break;
          // approximation: high word not tracked
          case MTIMECMPH:
            this.mtimecmpHigh[cpuCore] = value >>> 0;
            break;
          case MTIMECMP:
            this.rp2040.setInterruptCore(this.sio_mtimecmp_irq, false, cpuCore);
            this.mtimecmpAlarm[cpuCore].target = value >>> 0;
            break;
          default:
            this.sioCore[cpuCore].writeUint32(offset, value);
        }
        let pinsToUpdate = this.gpioValue ^ prevGpioValue | this.gpioOutputEnable ^ prevGpioOutputEnable;
        const { gpio } = this.rp2040;
        if (pinsToUpdate) {
          for (let gpioIndex = 0; gpioIndex < 32; gpioIndex++) {
            if (pinsToUpdate & 1 << gpioIndex) {
              gpio[gpioIndex].checkForUpdates();
            }
          }
        }
        pinsToUpdate = this.gpioHiValue ^ prevGpioHiValue | this.gpioHiOutputEnable ^ prevGpioHiOutputEnable;
        if (pinsToUpdate) {
          for (let gpioIndex = 32; gpioIndex < gpio.length; gpioIndex++) {
            if (pinsToUpdate & 1 << gpioIndex - 32) {
              gpio[gpioIndex].checkForUpdates();
            }
          }
        }
      }
      getPinValue(index) {
        if (index < 32) {
          return !!(this.gpioValue & 1 << index);
        } else if (index < 48) {
          return !!(this.gpioHiValue & 1 << index - 32);
        }
        return false;
      }
      getOutputEnabled(index) {
        if (index < 32) {
          return !!(this.gpioOutputEnable & 1 << index);
        } else if (index < 48) {
          return !!(this.gpioHiOutputEnable & 1 << index - 32);
        }
        return false;
      }
    };
    exports2.RPSIO = RPSIO;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/watchdog.js
var require_watchdog = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/watchdog.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPWatchdog = void 0;
    var timer32_1 = require_timer32();
    var peripheral_12 = require_peripheral();
    var CTRL = 0;
    var LOAD = 4;
    var REASON = 8;
    var SCRATCH0 = 12;
    var SCRATCH1 = 16;
    var SCRATCH2 = 20;
    var SCRATCH3 = 24;
    var SCRATCH4 = 28;
    var SCRATCH5 = 32;
    var SCRATCH6 = 36;
    var SCRATCH7 = 40;
    var TICK = 44;
    var TRIGGER = 1 << 31;
    var ENABLE = 1 << 30;
    var PAUSE_DBG1 = 1 << 26;
    var PAUSE_DBG0 = 1 << 25;
    var PAUSE_JTAG = 1 << 24;
    var TIME_MASK = 16777215;
    var TIME_SHIFT = 0;
    var LOAD_MASK = 16777215;
    var LOAD_SHIFT = 0;
    var FORCE = 1 << 1;
    var TIMER = 1 << 0;
    var RUNNING = 1 << 10;
    var TICK_ENABLE = 1 << 9;
    var TICK_FREQUENCY = 2e6;
    var RPWatchdog = class extends peripheral_12.BasePeripheral {
      // User provided
      constructor(rp2040, name) {
        super(rp2040, name);
        this.scratchData = new Uint32Array(8);
        this.enable = false;
        this.tickEnable = true;
        this.reason = 0;
        this.pauseDbg0 = true;
        this.pauseDbg1 = true;
        this.pauseJtag = true;
        this.onWatchdogTrigger = () => {
          this.rp2040.logger.warn(this.name, "Watchdog triggered, but no reset handler provided");
        };
        this.timer = new timer32_1.Timer32("RPWatchdog_timer", rp2040.clock, TICK_FREQUENCY);
        this.timer.mode = timer32_1.TimerMode.Decrement;
        this.timer.enable = false;
        this.timer.top = TIME_MASK;
        this.alarm = new timer32_1.Timer32PeriodicAlarm("RPWatchdog_alarm", this.timer, () => {
          var _a;
          this.reason = TIMER;
          (_a = this.onWatchdogTrigger) === null || _a === void 0 ? void 0 : _a.call(this);
        });
        this.alarm.target = 0;
        this.alarm.enable = false;
      }
      /**
       * Resets CTRL/LOAD/TICK/REASON, but leaves `scratchData` untouched: per the
       * datasheet (§12.9.5), scratch survives a watchdog-triggered reset — only a
       * POWMAN chip-level reset or `rst_n_run` clears it — since the bootrom's
       * vectored-boot info must survive exactly the reset the watchdog caused.
       */
      reset() {
        this.enable = false;
        this.tickEnable = true;
        this.reason = 0;
        this.pauseDbg0 = true;
        this.pauseDbg1 = true;
        this.pauseJtag = true;
        this.timer.enable = false;
        this.timer.set(0);
        this.alarm.enable = false;
      }
      readUint32(offset) {
        switch (offset) {
          case CTRL:
            return (this.timer.enable ? ENABLE : 0) | (this.pauseDbg0 ? PAUSE_DBG0 : 0) | (this.pauseDbg1 ? PAUSE_DBG1 : 0) | (this.pauseJtag ? PAUSE_JTAG : 0) | (this.timer.counter & TIME_MASK) << TIME_SHIFT;
          case REASON:
            return this.reason;
          case SCRATCH0:
          case SCRATCH1:
          case SCRATCH2:
          case SCRATCH3:
          case SCRATCH4:
          case SCRATCH5:
          case SCRATCH6:
          case SCRATCH7:
            return this.scratchData[offset - SCRATCH0 >> 2];
          case TICK:
            return this.tickEnable ? RUNNING | TICK_ENABLE : 0;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        var _a;
        switch (offset) {
          case CTRL:
            if (value & TRIGGER) {
              this.reason = FORCE;
              (_a = this.onWatchdogTrigger) === null || _a === void 0 ? void 0 : _a.call(this);
            }
            this.enable = !!(value & ENABLE);
            this.timer.enable = this.enable && this.tickEnable;
            this.alarm.enable = this.enable && this.tickEnable;
            this.pauseDbg0 = !!(value & PAUSE_DBG0);
            this.pauseDbg1 = !!(value & PAUSE_DBG1);
            this.pauseJtag = !!(value & PAUSE_JTAG);
            break;
          case LOAD:
            this.timer.set(value >>> LOAD_SHIFT & LOAD_MASK);
            break;
          case SCRATCH0:
          case SCRATCH1:
          case SCRATCH2:
          case SCRATCH3:
          case SCRATCH4:
          case SCRATCH5:
          case SCRATCH6:
          case SCRATCH7:
            this.scratchData[offset - SCRATCH0 >> 2] = value;
            break;
          case TICK:
            this.tickEnable = !!(value & TICK_ENABLE);
            this.timer.enable = this.enable && this.tickEnable;
            this.alarm.enable = this.enable && this.tickEnable;
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPWatchdog = RPWatchdog;
  }
});

// node_modules/rp2350js/dist/cjs/utils/time.js
var require_time = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/time.js"(exports, module) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.getCurrentMicroseconds = getCurrentMicroseconds;
    exports.formatTime = formatTime;
    function getCurrentMicroseconds() {
      if (typeof performance != "undefined") {
        return Math.floor(performance.now() * 1e3);
      } else {
        return Math.floor(eval("require")("perf_hooks").performance.now() * 1e3);
      }
    }
    function leftPad(value, minLength, padChar = " ") {
      if (value.length < minLength) {
        value = padChar + value;
      }
      return value;
    }
    function rightPad(value, minLength, padChar = " ") {
      if (value.length < minLength) {
        value += padChar;
      }
      return value;
    }
    function formatTime(date) {
      const hours = leftPad(date.getHours().toString(), 2, "0");
      const minutes = leftPad(date.getMinutes().toString(), 2, "0");
      const seconds = leftPad(date.getSeconds().toString(), 2, "0");
      const milliseconds = rightPad(date.getMilliseconds().toString(), 3);
      return `${hours}:${minutes}:${seconds}.${milliseconds}`;
    }
  }
});

// node_modules/rp2350js/dist/cjs/utils/logging.js
var require_logging = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/logging.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.ConsoleLogger = exports2.LogLevel = void 0;
    var time_1 = require_time();
    var LogLevel;
    (function(LogLevel2) {
      LogLevel2[LogLevel2["Debug"] = 0] = "Debug";
      LogLevel2[LogLevel2["Info"] = 1] = "Info";
      LogLevel2[LogLevel2["Warn"] = 2] = "Warn";
      LogLevel2[LogLevel2["Error"] = 3] = "Error";
    })(LogLevel || (exports2.LogLevel = LogLevel = {}));
    var ConsoleLogger = class {
      constructor(currentLogLevel, throwOnError = true) {
        this.currentLogLevel = currentLogLevel;
        this.throwOnError = throwOnError;
      }
      aboveLogLevel(logLevel) {
        return logLevel >= this.currentLogLevel ? true : false;
      }
      formatMessage(componentName, message) {
        const currentTime = (0, time_1.formatTime)(/* @__PURE__ */ new Date());
        return `${currentTime} [${componentName}] ${message}`;
      }
      debug(componetName, message) {
        if (this.aboveLogLevel(LogLevel.Debug)) {
          console.debug(this.formatMessage(componetName, message));
        }
      }
      warn(componetName, message) {
        if (this.aboveLogLevel(LogLevel.Warn)) {
          console.warn(this.formatMessage(componetName, message));
        }
      }
      error(componentName, message) {
        if (this.aboveLogLevel(LogLevel.Error)) {
          console.error(this.formatMessage(componentName, message));
          if (this.throwOnError) {
            throw new Error(`[${componentName}] ${message}`);
          }
        }
      }
      info(componentName, message) {
        if (this.aboveLogLevel(LogLevel.Info)) {
          console.info(this.formatMessage(componentName, message));
        }
      }
    };
    exports2.ConsoleLogger = ConsoleLogger;
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/registers.js
var require_registers = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/registers.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.M33Registers = exports2.XPSR_T = exports2.XPSR_Q = exports2.XPSR_V = exports2.XPSR_C = exports2.XPSR_Z = exports2.XPSR_N = void 0;
    exports2.XPSR_N = 2147483648;
    exports2.XPSR_Z = 1073741824;
    exports2.XPSR_C = 536870912;
    exports2.XPSR_V = 268435456;
    exports2.XPSR_Q = 134217728;
    exports2.XPSR_T = 16777216;
    var XPSR_GE_SHIFT = 16;
    var XPSR_GE_MASK = 983040;
    var XPSR_IT_COND_MASK = 100663296;
    var XPSR_IT_MASK_MASK = 64512;
    var XPSR_IT_MASK = XPSR_IT_COND_MASK | XPSR_IT_MASK_MASK;
    var XPSR_IPSR_MASK = 511;
    var M33Registers = class {
      constructor() {
        this.r = new Uint32Array(16);
        this.xpsr = exports2.XPSR_T;
        this.primask = 0;
        this.basepri = 0;
        this.faultmask = 0;
        this.control = 0;
        this.msp = 0;
        this.psp = 0;
        this.msp_ns = 0;
        this.psp_ns = 0;
        this.msplim = 0;
        this.psplim = 0;
        this.msplim_ns = 0;
        this.psplim_ns = 0;
        this.primask_ns = 0;
        this.basepri_ns = 0;
        this.faultmask_ns = 0;
        this.control_ns = 0;
        this.s = new Float32Array(32);
        this.fpscr = 0;
      }
      /** Reset to a fresh post-power-on state. T bit set (Thumb always). */
      reset() {
        this.r.fill(0);
        this.xpsr = exports2.XPSR_T;
        this.primask = 0;
        this.basepri = 0;
        this.faultmask = 0;
        this.control = 0;
        this.msp = 0;
        this.psp = 0;
        this.msp_ns = 0;
        this.psp_ns = 0;
        this.msplim = 0;
        this.psplim = 0;
        this.msplim_ns = 0;
        this.psplim_ns = 0;
        this.primask_ns = 0;
        this.basepri_ns = 0;
        this.faultmask_ns = 0;
        this.control_ns = 0;
        this.s.fill(0);
        this.fpscr = 0;
      }
      // --- Flag accessors ---
      get N() {
        return (this.xpsr & exports2.XPSR_N) !== 0;
      }
      set N(v) {
        if (v)
          this.xpsr |= exports2.XPSR_N;
        else
          this.xpsr &= ~exports2.XPSR_N;
      }
      get Z() {
        return (this.xpsr & exports2.XPSR_Z) !== 0;
      }
      set Z(v) {
        if (v)
          this.xpsr |= exports2.XPSR_Z;
        else
          this.xpsr &= ~exports2.XPSR_Z;
      }
      get C() {
        return (this.xpsr & exports2.XPSR_C) !== 0;
      }
      set C(v) {
        if (v)
          this.xpsr |= exports2.XPSR_C;
        else
          this.xpsr &= ~exports2.XPSR_C;
      }
      get V() {
        return (this.xpsr & exports2.XPSR_V) !== 0;
      }
      set V(v) {
        if (v)
          this.xpsr |= exports2.XPSR_V;
        else
          this.xpsr &= ~exports2.XPSR_V;
      }
      get Q() {
        return (this.xpsr & exports2.XPSR_Q) !== 0;
      }
      /** Q is sticky — once set it stays set until explicitly cleared via MSR. */
      setQ() {
        this.xpsr |= exports2.XPSR_Q;
      }
      clearQ() {
        this.xpsr &= ~exports2.XPSR_Q;
      }
      /** Read GE[3:0] flags from xPSR[19:16]. */
      get GE() {
        return this.xpsr >>> XPSR_GE_SHIFT & 15;
      }
      /** Write GE[3:0] flags into xPSR[19:16]. */
      set GE(value) {
        this.xpsr = this.xpsr & ~XPSR_GE_MASK | (value & 15) << XPSR_GE_SHIFT;
      }
      /** Set N and Z flags from a 32-bit unsigned result. */
      setNZ(result) {
        this.N = (result & 2147483648) !== 0;
        this.Z = result >>> 0 === 0;
      }
      /** Set all four NZCV flags. */
      setNZCV(n, z, c, v) {
        this.N = n;
        this.Z = z;
        this.C = c;
        this.V = v;
      }
      /** Read IT block state as a single byte (cond[7:4]:mask[3:0]). 0 = not in IT block. */
      get itState() {
        return this.xpsr >>> 19 & 192 | this.xpsr >>> 10 & 63;
      }
      /** Write IT block state from a single byte. */
      set itState(value) {
        this.xpsr = this.xpsr & ~XPSR_IT_MASK | (value & 192) << 19 | (value & 63) << 10;
      }
      /** IPSR field — exception number (0 = Thread mode). */
      get ipsr() {
        return this.xpsr & XPSR_IPSR_MASK;
      }
      /** True if the processor is in Handler mode (IPSR != 0). */
      inHandlerMode() {
        return this.ipsr !== 0;
      }
      // --- Named register accessors ---
      get sp() {
        return this.r[13];
      }
      set sp(value) {
        this.r[13] = value >>> 0;
      }
      get lr() {
        return this.r[14];
      }
      set lr(value) {
        this.r[14] = value >>> 0;
      }
      get pc() {
        return this.r[15];
      }
      set pc(value) {
        this.r[15] = value >>> 0;
      }
      /**
       * Returns true if the active SP is PSP (Thread mode + CONTROL.SPSEL=1).
       * Handler mode always uses MSP regardless of SPSEL.
       */
      activeSpIsPsp() {
        return !this.inHandlerMode() && (this.control & 2) !== 0;
      }
      /**
       * Sync R13 to the appropriate banked SP (MSP or PSP) before switching.
       * Plain instructions (PUSH/POP/SUB SP) write r[13] directly without
       * touching msp/psp; sync before any mode or SPSEL change.
       */
      syncSpToBanked() {
        if (this.activeSpIsPsp()) {
          this.psp = this.r[13];
        } else {
          this.msp = this.r[13];
        }
      }
      /** Sync R13 from the appropriate banked SP after switching. */
      syncSpFromBanked() {
        this.r[13] = this.activeSpIsPsp() ? this.psp : this.msp;
      }
    };
    exports2.M33Registers = M33Registers;
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/conditions.js
var require_conditions = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/conditions.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.conditionPassed = conditionPassed;
    function conditionPassed(regs, cond) {
      switch (cond & 15) {
        case 0:
          return regs.Z;
        // EQ
        case 1:
          return !regs.Z;
        // NE
        case 2:
          return regs.C;
        // CS / HS
        case 3:
          return !regs.C;
        // CC / LO
        case 4:
          return regs.N;
        // MI
        case 5:
          return !regs.N;
        // PL
        case 6:
          return regs.V;
        // VS
        case 7:
          return !regs.V;
        // VC
        case 8:
          return regs.C && !regs.Z;
        // HI
        case 9:
          return !regs.C || regs.Z;
        // LS
        case 10:
          return regs.N === regs.V;
        // GE
        case 11:
          return regs.N !== regs.V;
        // LT
        case 12:
          return !regs.Z && regs.N === regs.V;
        // GT
        case 13:
          return regs.Z || regs.N !== regs.V;
        // LE
        case 14:
          return true;
        // AL
        default:
          return true;
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/execute-thumb16.js
var require_execute_thumb16 = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/execute-thumb16.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.executeThumb16 = executeThumb16;
    exports2.advanceItState = advanceItState;
    exports2.bxWritePC = bxWritePC;
    var conditions_12 = require_conditions();
    var spRegister = 13;
    var pcRegister = 15;
    function signExtend8(value) {
      return value << 24 >> 24;
    }
    function signExtend16(value) {
      return value << 16 >> 16;
    }
    function readU8(core, address) {
      return core.chip.readUint8(address);
    }
    function readU32(core, address) {
      return core.chip.readUint32(address) >>> 0;
    }
    function advanceItState(core) {
      const it = core.regs.itState;
      if ((it & 7) === 0) {
        core.regs.itState = 0;
      } else {
        core.regs.itState = it & 224 | it << 1 & 31;
      }
    }
    function cyclesIO(core, addr, write = false) {
      addr = addr >>> 0;
      const chip = core.chip;
      if (addr >= 3489660928 && addr < 3758096384)
        return 0;
      if (addr >= 1073741824 && addr < 1342177280)
        return write ? 4 : 3;
      void chip;
      return 1;
    }
    function subFlags(core, minuend, subtrahend, setFlags = true) {
      const result = minuend - subtrahend >>> 0;
      if (setFlags) {
        core.regs.N = (result & 2147483648) !== 0;
        core.regs.Z = result === 0;
        core.regs.C = minuend >>> 0 >= subtrahend;
        core.regs.V = !!(result & 2147483648) && !(minuend & 2147483648) && !!(subtrahend & 2147483648) || !(result & 2147483648) && !!(minuend & 2147483648) && !(subtrahend & 2147483648);
      }
      return result;
    }
    function addFlags(core, a, b, setFlags = true) {
      const unsignedSum = a + b >>> 0;
      const signedSum = (a | 0) + (b | 0);
      const result = a + b;
      if (setFlags) {
        core.regs.N = (result & 2147483648) !== 0;
        core.regs.Z = (result & 4294967295) === 0;
        core.regs.C = result !== unsignedSum;
        core.regs.V = (result | 0) !== signedSum;
      }
      return result & 4294967295;
    }
    function executeThumb16(core, opcodePC, opcode) {
      var _a, _b;
      const regs = core.regs;
      let deltaCycles = 1;
      const inItBlock = regs.itState !== 0;
      if (opcode >> 6 === 261) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        regs.r[Rdn] = addFlags(core, regs.r[Rm], regs.r[Rdn] + (regs.C ? 1 : 0), !inItBlock);
      } else if (opcode >> 11 === 21) {
        const imm8 = opcode & 255;
        const Rd = opcode >> 8 & 7;
        regs.r[Rd] = regs.sp + (imm8 << 2) >>> 0;
      } else if (opcode >> 7 === 352) {
        const imm32 = (opcode & 127) << 2;
        regs.sp = regs.sp + imm32 >>> 0;
      } else if (opcode >> 9 === 14) {
        const imm3 = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = addFlags(core, regs.r[Rn], imm3, !inItBlock);
      } else if (opcode >> 11 === 6) {
        const imm8 = opcode & 255;
        const Rdn = opcode >> 8 & 7;
        regs.r[Rdn] = addFlags(core, regs.r[Rdn], imm8, !inItBlock);
      } else if (opcode >> 9 === 12) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = addFlags(core, regs.r[Rn], regs.r[Rm], !inItBlock);
      } else if (opcode >> 8 === 68) {
        const Rm = opcode >> 3 & 15;
        const Rdn = (opcode & 128) >> 4 | opcode & 7;
        const leftValue = Rdn === pcRegister ? regs.pc + 2 : regs.r[Rdn];
        const rightValue = regs.r[Rm];
        const result = leftValue + rightValue;
        if (Rdn !== spRegister && Rdn !== pcRegister) {
          regs.r[Rdn] = result >>> 0;
        } else if (Rdn === pcRegister) {
          regs.pc = (result & ~1) >>> 0;
          deltaCycles++;
        } else if (Rdn === spRegister) {
          regs.r[Rdn] = result >>> 0;
        }
      } else if (opcode >> 11 === 20) {
        const imm8 = opcode & 255;
        const Rd = opcode >> 8 & 7;
        regs.r[Rd] = (opcodePC & 4294967292) + 4 + (imm8 << 2) >>> 0;
      } else if (opcode >> 6 === 256) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const result = (regs.r[Rdn] & regs.r[Rm]) >>> 0;
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
        }
      } else if (opcode >> 11 === 2) {
        const imm5 = opcode >> 6 & 31;
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        const shiftN = imm5 ? imm5 : 32;
        const result = shiftN < 32 ? input >> shiftN : (input & 2147483648) >> 31;
        regs.r[Rd] = result >>> 0;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = (input & 1 << shiftN - 1) !== 0;
        }
      } else if (opcode >> 6 === 260) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const input = regs.r[Rdn];
        const shiftAmount = regs.r[Rm] & 255;
        const signedInput = input | 0;
        let result;
        let carry;
        if (shiftAmount === 0) {
          result = input;
          carry = regs.C;
        } else if (shiftAmount < 32) {
          result = signedInput >> shiftAmount >>> 0;
          carry = (signedInput >> shiftAmount - 1 & 1) !== 0;
        } else {
          result = signedInput >> 31 >>> 0;
          carry = signedInput < 0;
        }
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = carry;
        }
      } else if (opcode >> 12 === 13 && (opcode >> 9 & 7) !== 7) {
        let imm8 = (opcode & 255) << 1;
        const cond = opcode >> 8 & 15;
        if (imm8 & 1 << 8)
          imm8 = (imm8 & 511) - 512;
        if ((0, conditions_12.conditionPassed)(regs, cond)) {
          regs.pc = regs.pc + imm8 + 2 >>> 0;
          deltaCycles++;
        }
      } else if (opcode >> 11 === 28) {
        if (core.chip.readUint16(opcodePC + 2) === 43981 && core.chip.readUint16(opcodePC + 4) === 65535) {
          let profTag = "";
          for (let i = opcodePC + 6; ; i++) {
            const ch = core.chip.readUint8(i);
            if (ch === 0)
              break;
            profTag += String.fromCharCode(ch);
          }
          core.chip.onTrace(core.coreIndex, opcodePC, profTag);
        }
        let imm11 = (opcode & 2047) << 1;
        if (imm11 & 1 << 11)
          imm11 = (imm11 & 2047) - 2048;
        regs.pc = regs.pc + imm11 + 2 >>> 0;
        deltaCycles++;
      } else if (opcode >> 6 === 270) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const result = regs.r[Rdn] &= ~regs.r[Rm];
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
        }
      } else if (opcode >> 8 === 190) {
        const imm8 = opcode & 255;
        core.breakRewind = 2;
        (_a = core.onBreak) === null || _a === void 0 ? void 0 : _a.call(core, imm8);
      } else if (opcode >> 7 === 143 && (opcode & 7) === 0) {
        const Rm = opcode >> 3 & 15;
        regs.lr = (regs.pc | 1) >>> 0;
        regs.pc = (regs.r[Rm] & ~1) >>> 0;
        deltaCycles++;
        core.blTaken(core, true);
      } else if (opcode >> 7 === 142 && (opcode & 7) === 0) {
        const Rm = opcode >> 3 & 15;
        bxWritePC(core, regs.r[Rm]);
        deltaCycles++;
      } else if ((opcode & 62720) === 45312) {
        const Rn = opcode & 7;
        const imm5 = opcode >> 3 & 31;
        const i = opcode >> 9 & 1;
        const nonzero = (opcode & 2048) !== 0;
        const offset = (i << 6 | imm5 << 3) >>> 0;
        void offset;
        const imm = i << 6 | imm5 << 1;
        const take = nonzero ? regs.r[Rn] !== 0 : regs.r[Rn] === 0;
        if (take) {
          regs.pc = regs.pc + imm + 2 >>> 0;
          void imm;
          deltaCycles++;
        }
      } else if (opcode >> 6 === 267) {
        const Rm = opcode >> 3 & 7;
        const Rn = opcode & 7;
        addFlags(core, regs.r[Rn], regs.r[Rm]);
      } else if (opcode >> 11 === 5) {
        const Rn = opcode >> 8 & 7;
        const imm8 = opcode & 255;
        subFlags(core, regs.r[Rn], imm8);
      } else if (opcode >> 6 === 266) {
        const Rm = opcode >> 3 & 7;
        const Rn = opcode & 7;
        subFlags(core, regs.r[Rn], regs.r[Rm]);
      } else if (opcode >> 8 === 69) {
        const Rm = opcode >> 3 & 15;
        const Rn = opcode >> 4 & 8 | opcode & 7;
        subFlags(core, regs.r[Rn], regs.r[Rm]);
      } else if ((opcode & 65512) === 46688) {
        const enable = (opcode & 16) === 0;
        const affectFault = (opcode & 1) !== 0;
        const affectPrimask = (opcode & 2) !== 0;
        if (affectPrimask) {
          regs.primask = enable ? 0 : 1;
          core.interruptsUpdated = true;
        }
        if (affectFault) {
          regs.faultmask = enable ? 0 : 1;
          core.interruptsUpdated = true;
        }
      } else if (opcode >> 6 === 257) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const result = (regs.r[Rm] ^ regs.r[Rdn]) >>> 0;
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
        }
      } else if (opcode >> 8 === 191) {
        if ((opcode & 15) !== 0) {
          regs.itState = opcode & 255;
        } else {
          handleHint(core, opcode);
        }
      } else if (opcode >> 11 === 25) {
        const Rn = opcode >> 8 & 7;
        const regList = opcode & 255;
        let address = regs.r[Rn];
        for (let i = 0; i < 8; i++) {
          if (regList & 1 << i) {
            regs.r[i] = readU32(core, address);
            address += 4;
            deltaCycles++;
          }
        }
        if (!(regList & 1 << Rn)) {
          regs.r[Rn] = address >>> 0;
        }
      } else if (opcode >> 11 === 13) {
        const imm5 = (opcode >> 6 & 31) << 2;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rn] + imm5 >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint32Unaligned(addr);
      } else if (opcode >> 11 === 19) {
        const Rt = opcode >> 8 & 7;
        const imm8 = opcode & 255;
        const addr = regs.sp + (imm8 << 2) >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint32Unaligned(addr);
      } else if (opcode >> 11 === 9) {
        const imm8 = (opcode & 255) << 2;
        const Rt = opcode >> 8 & 7;
        const nextPC = regs.pc + 2 >>> 0;
        const addr = (nextPC & 4294967292) + imm8 >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint32Unaligned(addr);
      } else if (opcode >> 9 === 44) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint32Unaligned(addr);
      } else if (opcode >> 11 === 15) {
        const imm5 = opcode >> 6 & 31;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rn] + imm5 >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = readU8(core, addr);
      } else if (opcode >> 9 === 46) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = readU8(core, addr);
      } else if (opcode >> 11 === 17) {
        const imm5 = opcode >> 6 & 31;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rn] + (imm5 << 1) >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint16Unaligned(addr);
      } else if (opcode >> 9 === 45) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = core.readUint16Unaligned(addr);
      } else if (opcode >> 9 === 43) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = signExtend8(readU8(core, addr)) >>> 0;
      } else if (opcode >> 9 === 47) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const addr = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, addr);
        regs.r[Rt] = signExtend16(core.readUint16Unaligned(addr)) >>> 0;
      } else if (opcode >> 11 === 0) {
        const imm5 = opcode >> 6 & 31;
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        const result = input << imm5 >>> 0;
        regs.r[Rd] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = imm5 ? (input & 1 << 32 - imm5) !== 0 : regs.C;
        }
      } else if (opcode >> 6 === 258) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const input = regs.r[Rdn];
        const shiftCount = regs.r[Rm] & 255;
        let result;
        let carry;
        if (shiftCount === 0) {
          result = input;
          carry = regs.C;
        } else if (shiftCount < 32) {
          result = input << shiftCount >>> 0;
          carry = (input >>> 32 - shiftCount & 1) !== 0;
        } else if (shiftCount === 32) {
          result = 0;
          carry = (input & 1) !== 0;
        } else {
          result = 0;
          carry = false;
        }
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = carry;
        }
      } else if (opcode >> 11 === 1) {
        const imm5 = opcode >> 6 & 31;
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        const result = imm5 ? input >>> imm5 : 0;
        regs.r[Rd] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = (input >>> (imm5 ? imm5 - 1 : 31) & 1) !== 0;
        }
      } else if (opcode >> 6 === 259) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const shiftAmount = regs.r[Rm] & 255;
        const input = regs.r[Rdn];
        let result;
        let carry;
        if (shiftAmount === 0) {
          result = input;
          carry = regs.C;
        } else if (shiftAmount < 32) {
          result = input >>> shiftAmount;
          carry = (input >>> shiftAmount - 1 & 1) !== 0;
        } else if (shiftAmount === 32) {
          result = 0;
          carry = input >>> 31 !== 0;
        } else {
          result = 0;
          carry = false;
        }
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = carry;
        }
      } else if (opcode >> 8 === 70) {
        const Rm = opcode >> 3 & 15;
        const Rd = opcode >> 4 & 8 | opcode & 7;
        const value = Rm === pcRegister ? regs.pc + 2 : regs.r[Rm];
        if (Rd === pcRegister) {
          bxWritePC(core, value >>> 0);
          deltaCycles++;
        } else if (Rd === spRegister) {
          regs.r[Rd] = (value & ~3) >>> 0;
        } else {
          regs.r[Rd] = value >>> 0;
        }
      } else if (opcode >> 11 === 4) {
        const value = opcode & 255;
        const Rd = opcode >> 8 & 7;
        regs.r[Rd] = value;
        if (!inItBlock) {
          regs.N = (value & 2147483648) !== 0;
          regs.Z = value === 0;
        }
      } else if (opcode >> 6 === 269) {
        const Rn = opcode >> 3 & 7;
        const Rdm = opcode & 7;
        const result = Math.imul(regs.r[Rn] | 0, regs.r[Rdm] | 0);
        regs.r[Rdm] = result >>> 0;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = (result & 4294967295) === 0;
        }
      } else if (opcode >> 6 === 271) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const result = ~regs.r[Rm] >>> 0;
        regs.r[Rd] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
        }
      } else if (opcode >> 6 === 268) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const result = (regs.r[Rdn] | regs.r[Rm]) >>> 0;
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = (result & 4294967295) === 0;
        }
      } else if (opcode >> 9 === 94) {
        const P = opcode >> 8 & 1;
        let address = regs.sp;
        for (let i = 0; i <= 7; i++) {
          if (opcode & 1 << i) {
            regs.r[i] = readU32(core, address);
            address += 4;
            deltaCycles++;
          }
        }
        if (P) {
          const newSp = address + 4 >>> 0;
          const poppedPc = readU32(core, address);
          regs.sp = newSp;
          bxWritePC(core, poppedPc);
          deltaCycles += 2;
        } else {
          regs.sp = address >>> 0;
        }
      } else if (opcode >> 9 === 90) {
        let bitCount = 0;
        for (let i = 0; i <= 8; i++) {
          if (opcode & 1 << i)
            bitCount++;
        }
        let address = regs.sp - 4 * bitCount;
        for (let i = 0; i <= 7; i++) {
          if (opcode & 1 << i) {
            core.chip.writeUint32(address, regs.r[i]);
            deltaCycles++;
            address += 4;
          }
        }
        if (opcode & 1 << 8) {
          core.chip.writeUint32(address, regs.lr);
        }
        regs.sp = regs.sp - 4 * bitCount >>> 0;
      } else if (opcode >> 6 === 744) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        regs.r[Rd] = ((input & 255) << 24 | (input >> 8 & 255) << 16 | (input >> 16 & 255) << 8 | input >> 24 & 255) >>> 0;
      } else if (opcode >> 6 === 745) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        regs.r[Rd] = ((input >> 16 & 255) << 24 | (input >> 24 & 255) << 16 | (input & 255) << 8 | input >> 8 & 255) >>> 0;
      } else if (opcode >> 6 === 747) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        const input = regs.r[Rm];
        regs.r[Rd] = signExtend16((input & 255) << 8 | input >> 8 & 255) >>> 0;
      } else if (opcode >> 6 === 263) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        const input = regs.r[Rdn];
        const shift = regs.r[Rm] & 255;
        let result;
        let carry;
        if (shift === 0) {
          result = input;
          carry = regs.C;
        } else {
          const eff = shift & 31;
          if (eff === 0) {
            result = input;
            carry = input >>> 31 !== 0;
          } else {
            result = (input >>> eff | input << 32 - eff) >>> 0;
            carry = result >>> 31 !== 0;
          }
        }
        regs.r[Rdn] = result;
        if (!inItBlock) {
          regs.N = (result & 2147483648) !== 0;
          regs.Z = result === 0;
          regs.C = carry;
        }
      } else if (opcode >> 6 === 265) {
        const Rn = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = subFlags(core, 0, regs.r[Rn], !inItBlock);
      } else if (opcode === 18112) {
      } else if (opcode >> 6 === 262) {
        const Rm = opcode >> 3 & 7;
        const Rdn = opcode & 7;
        regs.r[Rdn] = subFlags(core, regs.r[Rdn], regs.r[Rm] + (1 - (regs.C ? 1 : 0)), !inItBlock);
      } else if (opcode >> 11 === 24) {
        const Rn = opcode >> 8 & 7;
        const regList = opcode & 255;
        let address = regs.r[Rn];
        for (let i = 0; i < 8; i++) {
          if (regList & 1 << i) {
            core.chip.writeUint32(address, regs.r[i]);
            address += 4;
            deltaCycles++;
          }
        }
        if (!(regList & 1 << Rn)) {
          regs.r[Rn] = address >>> 0;
        }
      } else if (opcode >> 11 === 12) {
        const imm5 = (opcode >> 6 & 31) << 2;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rn] + imm5 >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.writeUint32Unaligned(address, regs.r[Rt]);
      } else if (opcode >> 11 === 18) {
        const Rt = opcode >> 8 & 7;
        const imm8 = opcode & 255;
        const address = regs.sp + (imm8 << 2) >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.writeUint32Unaligned(address, regs.r[Rt]);
      } else if (opcode >> 9 === 40) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.writeUint32Unaligned(address, regs.r[Rt]);
      } else if (opcode >> 11 === 14) {
        const imm5 = opcode >> 6 & 31;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rn] + imm5 >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.chip.writeUint8(address, regs.r[Rt]);
      } else if (opcode >> 9 === 42) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.chip.writeUint8(address, regs.r[Rt]);
      } else if (opcode >> 11 === 16) {
        const imm5 = (opcode >> 6 & 31) << 1;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rn] + imm5 >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.writeUint16Unaligned(address, regs.r[Rt]);
      } else if (opcode >> 9 === 41) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rt = opcode & 7;
        const address = regs.r[Rm] + regs.r[Rn] >>> 0;
        deltaCycles += cyclesIO(core, address, true);
        core.writeUint16Unaligned(address, regs.r[Rt]);
      } else if (opcode >> 7 === 353) {
        const imm32 = (opcode & 127) << 2;
        regs.sp = regs.sp - imm32 >>> 0;
      } else if (opcode >> 9 === 15) {
        const imm3 = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = subFlags(core, regs.r[Rn], imm3, !inItBlock);
      } else if (opcode >> 11 === 7) {
        const imm8 = opcode & 255;
        const Rdn = opcode >> 8 & 7;
        regs.r[Rdn] = subFlags(core, regs.r[Rdn], imm8, !inItBlock);
      } else if (opcode >> 9 === 13) {
        const Rm = opcode >> 6 & 7;
        const Rn = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = subFlags(core, regs.r[Rn], regs.r[Rm], !inItBlock);
      } else if (opcode >> 8 === 223) {
        core.pendingSVCall = true;
        core.interruptsUpdated = true;
      } else if (opcode >> 6 === 713) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = signExtend8(regs.r[Rm]) >>> 0;
      } else if (opcode >> 6 === 712) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = signExtend16(regs.r[Rm]) >>> 0;
      } else if (opcode >> 6 === 264) {
        const Rm = opcode >> 3 & 7;
        const Rn = opcode & 7;
        const result = regs.r[Rn] & regs.r[Rm];
        regs.N = (result & 2147483648) !== 0;
        regs.Z = result === 0;
      } else if (opcode >> 8 === 222) {
        const imm8 = opcode & 255;
        core.breakRewind = 2;
        (_b = core.onBreak) === null || _b === void 0 ? void 0 : _b.call(core, imm8);
      } else if (opcode >> 6 === 715) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = regs.r[Rm] & 255;
      } else if (opcode >> 6 === 714) {
        const Rm = opcode >> 3 & 7;
        const Rd = opcode & 7;
        regs.r[Rd] = regs.r[Rm] & 65535;
      } else {
        return -1;
      }
      return deltaCycles;
    }
    function bxWritePC(core, address) {
      if (core.regs.inHandlerMode() && address >>> 24 === 255) {
        core.exceptionReturn(address & 268435455);
      } else {
        core.regs.pc = (address & ~1) >>> 0;
      }
    }
    function handleHint(core, opcode) {
      switch (opcode & 255) {
        case 0:
          return;
        case 16:
          return;
        case 32:
          if (core.eventRegistered) {
            core.eventRegistered = false;
          } else {
            core.waiting = true;
          }
          return;
        case 48:
          core.waiting = true;
          return;
        case 64:
          core.fireSEV();
          return;
        default:
          return;
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/fpu-helpers.js
var require_fpu_helpers = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/fpu-helpers.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.FPSCR_IDC = exports2.FPSCR_IXC = exports2.FPSCR_UFC = exports2.FPSCR_OFC = exports2.FPSCR_DZC = exports2.FPSCR_IOC = void 0;
    exports2.getFpscrNzcv = getFpscrNzcv;
    exports2.setFpscrNzcv = setFpscrNzcv;
    exports2.checkInput = checkInput;
    exports2.f32cmp = f32cmp;
    exports2.f32add = f32add;
    exports2.f32sub = f32sub;
    exports2.f32mul = f32mul;
    exports2.f32div = f32div;
    exports2.f32fma = f32fma;
    exports2.f32sqrt = f32sqrt;
    var INF = Infinity;
    var NEG_INF = -Infinity;
    var QNAN = NaN;
    exports2.FPSCR_IOC = 1 << 0;
    exports2.FPSCR_DZC = 1 << 1;
    exports2.FPSCR_OFC = 1 << 2;
    exports2.FPSCR_UFC = 1 << 3;
    exports2.FPSCR_IXC = 1 << 4;
    exports2.FPSCR_IDC = 1 << 7;
    function getFpscrNzcv(fpscr) {
      return {
        N: (fpscr & 2147483648) !== 0,
        Z: (fpscr & 1073741824) !== 0,
        C: (fpscr & 536870912) !== 0,
        V: (fpscr & 268435456) !== 0
      };
    }
    function setFpscrNzcv(fpscr, n, z, c, v) {
      return fpscr & ~4026531840 | (n ? 2147483648 : 0) | (z ? 1073741824 : 0) | (c ? 536870912 : 0) | (v ? 268435456 : 0);
    }
    function isDenormal(f) {
      return f !== 0 && Math.abs(f) < 11754943508222875e-54;
    }
    function checkInput(f, fpscr) {
      if (isDenormal(f)) {
        fpscr |= exports2.FPSCR_IDC;
        if ((fpscr & 256) !== 0) {
          return [f < 0 ? -0 : 0, fpscr];
        }
      }
      return [f, fpscr];
    }
    function f32cmp(fpscr, a, b) {
      if (isNaN(a) || isNaN(b)) {
        fpscr = setFpscrNzcv(fpscr, false, false, true, true);
        return fpscr | exports2.FPSCR_IOC;
      }
      let n, z, c, v;
      if (a < b) {
        [n, z, c, v] = [true, false, false, false];
      } else if (a > b) {
        [n, z, c, v] = [false, false, true, false];
      } else {
        [n, z, c, v] = [false, true, true, false];
      }
      return setFpscrNzcv(fpscr, n, z, c, v);
    }
    function f32add(fpscr, a, b) {
      [a, fpscr] = checkInput(a, fpscr);
      [b, fpscr] = checkInput(b, fpscr);
      let result = Math.fround(a + b);
      [result, fpscr] = postProcess(result, a, b, fpscr, "add");
      return [result, fpscr];
    }
    function f32sub(fpscr, a, b) {
      return f32add(fpscr, a, -b);
    }
    function f32mul(fpscr, a, b) {
      [a, fpscr] = checkInput(a, fpscr);
      [b, fpscr] = checkInput(b, fpscr);
      let result = Math.fround(a * b);
      [result, fpscr] = postProcess(result, a, b, fpscr, "mul");
      return [result, fpscr];
    }
    function f32div(fpscr, a, b) {
      [a, fpscr] = checkInput(a, fpscr);
      [b, fpscr] = checkInput(b, fpscr);
      if (b === 0 && a !== 0 && !isNaN(a)) {
        fpscr |= exports2.FPSCR_DZC;
        return [a / b, fpscr];
      }
      let result = Math.fround(a / b);
      [result, fpscr] = postProcess(result, a, b, fpscr, "div");
      return [result, fpscr];
    }
    function f32fma(fpscr, addend, a, b, negateAddend, negateProduct) {
      [addend, fpscr] = checkInput(addend, fpscr);
      [a, fpscr] = checkInput(a, fpscr);
      [b, fpscr] = checkInput(b, fpscr);
      if ((a === 0 || b === 0) && (Math.abs(a) === INF || Math.abs(b) === INF)) {
        fpscr |= exports2.FPSCR_IOC;
      }
      let product = a * b;
      if (negateProduct)
        product = -product;
      const signedAddend = negateAddend ? -addend : addend;
      const result = Math.fround(signedAddend + product);
      return postProcess(result, signedAddend, product, fpscr, "add");
    }
    function f32sqrt(fpscr, a) {
      [a, fpscr] = checkInput(a, fpscr);
      if (a < 0 && !isNaN(a)) {
        return [QNAN, fpscr | exports2.FPSCR_IOC];
      }
      let result = Math.fround(Math.sqrt(a));
      [result, fpscr] = postProcess(result, a, 0, fpscr, "sqrt");
      return [result, fpscr];
    }
    function postProcess(result, a, b, fpscr, op) {
      if (isNaN(result)) {
        if (op === "mul" && (a === 0 || b === 0) && (a === INF || b === INF || a === NEG_INF || b === NEG_INF)) {
          fpscr |= exports2.FPSCR_IOC;
        }
        return [result, fpscr];
      }
      if (Math.abs(result) === INF) {
        fpscr |= exports2.FPSCR_OFC | exports2.FPSCR_IXC;
        return [result, fpscr];
      }
      if (isDenormal(result)) {
        if (fpscr & 256) {
          fpscr |= exports2.FPSCR_UFC | exports2.FPSCR_IDC;
          return [result < 0 ? -0 : 0, fpscr];
        }
        fpscr |= exports2.FPSCR_UFC | exports2.FPSCR_IXC;
        return [result, fpscr];
      }
      return [result, fpscr];
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/execute-fpu.js
var require_execute_fpu = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/execute-fpu.js"(exports2) {
    "use strict";
    var __createBinding = exports2 && exports2.__createBinding || (Object.create ? (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      var desc = Object.getOwnPropertyDescriptor(m, k);
      if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
        desc = { enumerable: true, get: function() {
          return m[k];
        } };
      }
      Object.defineProperty(o, k2, desc);
    }) : (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      o[k2] = m[k];
    }));
    var __setModuleDefault = exports2 && exports2.__setModuleDefault || (Object.create ? (function(o, v) {
      Object.defineProperty(o, "default", { enumerable: true, value: v });
    }) : function(o, v) {
      o["default"] = v;
    });
    var __importStar = exports2 && exports2.__importStar || /* @__PURE__ */ (function() {
      var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function(o2) {
          var ar = [];
          for (var k in o2) if (Object.prototype.hasOwnProperty.call(o2, k)) ar[ar.length] = k;
          return ar;
        };
        return ownKeys(o);
      };
      return function(mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) {
          for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        }
        __setModuleDefault(result, mod);
        return result;
      };
    })();
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.fpuExecute = fpuExecute;
    var fpu = __importStar(require_fpu_helpers());
    function getSd(hw0, hw1) {
      return (hw1 >>> 12 & 15) << 1 | hw0 >>> 6 & 1;
    }
    function getSn(hw0, hw1) {
      return (hw0 & 15) << 1 | hw1 >>> 7 & 1;
    }
    function getSm(hw0, hw1) {
      return (hw1 & 15) << 1 | hw1 >>> 5 & 1;
    }
    function fpuExecute(core, hw0, hw1) {
      const regs = core.regs;
      let fpscr = regs.fpscr;
      const coproc = hw1 >>> 8 & 15;
      if (coproc !== 10 && coproc !== 11)
        return -1;
      if ((core.ppb().cpacr & 3 << 20) !== 3 << 20) {
        core.ppb().cfsr |= 1 << 21;
        return -1;
      }
      const opc1 = hw0 >>> 4 & 11;
      if ((hw0 & 65280) === 60928 && (opc1 === 3 || opc1 === 2 || opc1 === 8)) {
        const sd = getSd(hw0, hw1);
        const sn = getSn(hw0, hw1);
        const sm = getSm(hw0, hw1);
        const a = regs.s[sn];
        const b = regs.s[sm];
        let result;
        if (opc1 === 3) {
          const sub = (hw1 & 64) !== 0;
          [result, fpscr] = sub ? fpu.f32sub(fpscr, a, b) : fpu.f32add(fpscr, a, b);
        } else if (opc1 === 2) {
          const negate = (hw1 & 64) !== 0;
          [result, fpscr] = fpu.f32mul(fpscr, a, b);
          if (negate)
            result = -result;
        } else {
          [result, fpscr] = fpu.f32div(fpscr, a, b);
        }
        regs.s[sd] = Math.fround(result);
        regs.fpscr = fpscr;
        return 1;
      }
      if ((hw0 & 65280) === 60928 && (opc1 === 10 || opc1 === 9) && (hw1 & 16) === 0) {
        const sd = getSd(hw0, hw1);
        const sn = getSn(hw0, hw1);
        const sm = getSm(hw0, hw1);
        const negateAddend = opc1 === 9;
        const negateProduct = (hw1 & 64) !== 0;
        [regs.s[sd], fpscr] = fpu.f32fma(fpscr, regs.s[sd], regs.s[sn], regs.s[sm], negateAddend, negateProduct);
        regs.fpscr = fpscr;
        return 1;
      }
      if ((hw0 & 65280) === 60928 && (hw0 & 176) === 176 && (hw1 & 16) === 0) {
        const op2Lo = hw1 >>> 6 & 1;
        const sd = getSd(hw0, hw1);
        const sm = getSm(hw0, hw1);
        if (op2Lo === 0) {
          const imm8 = (hw0 & 15) << 4 | hw1 & 15;
          const sign = imm8 >>> 7 & 1;
          const b = imm8 >>> 6 & 1;
          const notB = b ^ 1;
          const repB = b ? 31 : 0;
          const payload = imm8 & 63;
          const bits = (sign << 31 | notB << 30 | repB << 25 | payload << 19) >>> 0;
          const buf = new ArrayBuffer(4);
          new DataView(buf).setUint32(0, bits, true);
          regs.s[sd] = new DataView(buf).getFloat32(0, true);
          return 1;
        }
        const opc3 = hw0 & 15;
        const nBit = hw1 >>> 7 & 1;
        let result;
        if (opc3 === 0 && nBit === 1) {
          result = Math.fround(Math.abs(regs.s[sm]));
          regs.s[sd] = result;
        } else if (opc3 === 1 && nBit === 1) {
          [result, fpscr] = fpu.f32sqrt(fpscr, regs.s[sm]);
          regs.s[sd] = result;
        } else if (opc3 === 1 && nBit === 0) {
          result = Math.fround(-regs.s[sm]);
          regs.s[sd] = result;
        } else if (opc3 === 4 || opc3 === 5) {
          const operand2 = opc3 === 5 ? 0 : regs.s[sm];
          fpscr = fpu.f32cmp(fpscr, regs.s[sd], operand2);
        } else if (opc3 === 0 && nBit === 0) {
          regs.s[sd] = regs.s[sm];
        } else if (opc3 === 8) {
          const signed = hw1 >>> 7 & 1;
          const buf = new ArrayBuffer(4);
          const dv = new DataView(buf);
          dv.setFloat32(0, regs.s[sm], true);
          const bits = dv.getUint32(0, true);
          regs.s[sd] = Math.fround(signed ? bits | 0 : bits >>> 0);
        } else if (opc3 === 10) {
          const signed = hw1 >>> 7 & 1;
          const esc = 2 * (hw1 & 15) + (hw1 >>> 5 & 1);
          const fbits = 32 - esc;
          const src = regs.s[sd];
          const buf = new ArrayBuffer(4);
          const dv = new DataView(buf);
          dv.setFloat32(0, src, true);
          const bits = dv.getUint32(0, true);
          const intVal = signed ? bits | 0 : bits >>> 0;
          const scale = Math.pow(2, fbits);
          regs.s[sd] = Math.fround(intVal / scale);
          regs.fpscr = fpscr;
          return 1;
        } else if (opc3 === 12 || opc3 === 13) {
          const signed = opc3 === 13;
          const src = regs.s[sm];
          let intVal;
          if (Number.isNaN(src)) {
            intVal = 0;
            fpscr |= fpu.FPSCR_IOC;
          } else {
            const truncated = Math.trunc(src);
            const [min, max] = signed ? [-2147483648, 2147483647] : [0, 4294967295];
            if (truncated < min) {
              intVal = min;
              fpscr |= fpu.FPSCR_IOC;
            } else if (truncated > max) {
              intVal = max;
              fpscr |= fpu.FPSCR_IOC;
            } else {
              intVal = truncated;
            }
          }
          const buf = new ArrayBuffer(4);
          const dv = new DataView(buf);
          dv.setUint32(0, intVal >>> 0, true);
          regs.s[sd] = dv.getFloat32(0, true);
        } else {
          return -1;
        }
        regs.fpscr = fpscr;
        return 1;
      }
      if (((hw0 & 65520) === 60480 || (hw0 & 65520) === 60496) && coproc === 10) {
        const isLoad = hw0 >>> 4 & 1;
        const rt = hw1 >>> 12 & 15;
        const rt2 = hw0 & 15;
        const crm = hw1 & 15;
        const sn = (crm & 1) << 4 | crm >>> 1 << 1;
        const sm = sn + 1;
        const buf = new ArrayBuffer(4);
        const dv = new DataView(buf);
        if (isLoad) {
          dv.setFloat32(0, regs.s[sn], true);
          regs.r[rt] = dv.getUint32(0, true);
          dv.setFloat32(0, regs.s[sm], true);
          regs.r[rt2] = dv.getUint32(0, true);
        } else {
          dv.setUint32(0, regs.r[rt] >>> 0, true);
          regs.s[sn] = dv.getFloat32(0, true);
          dv.setUint32(0, regs.r[rt2] >>> 0, true);
          regs.s[sm] = dv.getFloat32(0, true);
        }
        return 1;
      }
      if ((hw0 & 3840) === 3584 && (hw1 & 16) !== 0) {
        const opcHi = hw0 >>> 5 & 7;
        const l = hw0 >>> 4 & 1;
        const rt = hw1 >>> 12 & 15;
        if (opcHi === 7) {
          if (l === 1) {
            if (rt === 15) {
              const f = fpu.getFpscrNzcv(fpscr);
              regs.xpsr = regs.xpsr & ~4026531840 | (f.N ? 2147483648 : 0) | (f.Z ? 1073741824 : 0) | (f.C ? 536870912 : 0) | (f.V ? 268435456 : 0);
            } else {
              regs.r[rt] = fpscr;
            }
          } else {
            regs.fpscr = regs.r[rt];
          }
          return 2;
        }
        const sn = getSn(hw0, hw1);
        const buf = new ArrayBuffer(4);
        if (l === 0) {
          new DataView(buf).setUint32(0, regs.r[rt], true);
          regs.s[sn] = new DataView(buf).getFloat32(0, true);
        } else {
          new DataView(buf).setFloat32(0, regs.s[sn], true);
          regs.r[rt] = new DataView(buf).getUint32(0, true);
        }
        return 1;
      }
      if ((hw0 & 65280) === 60672 && (hw0 & 32) === 0) {
        const isLoad = (hw0 & 16) !== 0;
        const u = (hw0 & 128) !== 0;
        const sd = getSd(hw0, hw1);
        const rn = hw0 & 15;
        const imm8 = hw1 & 255;
        const offset = imm8 << 2;
        const base = rn === 15 ? (regs.pc & ~3) >>> 0 : regs.r[rn];
        const addr = (u ? base + offset : base - offset) >>> 0;
        const buf = new ArrayBuffer(4);
        if (isLoad) {
          new DataView(buf).setUint32(0, core.chip.readUint32(addr), true);
          regs.s[sd] = new DataView(buf).getFloat32(0, true);
        } else {
          new DataView(buf).setFloat32(0, regs.s[sd], true);
          core.chip.writeUint32(addr, new DataView(buf).getUint32(0, true));
        }
        return 2;
      }
      if (((hw0 & 65280) === 60416 || (hw0 & 65280) === 60672) && coproc === 10 && (hw0 >>> 5 & 7) >= 4) {
        const u = hw0 >>> 7 & 1;
        const w = hw0 >>> 5 & 1;
        const isLoad = hw0 >>> 4 & 1;
        const rn = hw0 & 15;
        const sd = getSd(hw0, hw1);
        const count = hw1 & 255;
        let addr = u ? regs.r[rn] >>> 0 : regs.r[rn] - count * 4 >>> 0;
        const buf = new ArrayBuffer(4);
        const dv = new DataView(buf);
        for (let i = 0; i < count; i++) {
          if (isLoad) {
            dv.setUint32(0, core.chip.readUint32(addr), true);
            regs.s[sd + i] = dv.getFloat32(0, true);
          } else {
            dv.setFloat32(0, regs.s[sd + i], true);
            core.chip.writeUint32(addr, dv.getUint32(0, true));
          }
          addr = addr + 4 >>> 0;
        }
        if (w) {
          regs.r[rn] = u ? regs.r[rn] + count * 4 >>> 0 : regs.r[rn] - count * 4 >>> 0;
        }
        return 2;
      }
      if (hw0 === 60717) {
        const sd = getSd(hw0, hw1);
        const imm8 = hw1 & 255;
        let addr = regs.sp - imm8 * 4 >>> 0;
        const buf = new ArrayBuffer(4);
        for (let i = 0; i < imm8; i++) {
          new DataView(buf).setFloat32(0, regs.s[sd + i], true);
          core.chip.writeUint32(addr, new DataView(buf).getUint32(0, true));
          addr = addr + 4 >>> 0;
        }
        regs.sp = regs.sp - imm8 * 4 >>> 0;
        return 2;
      }
      if (hw0 === 60605) {
        const sd = getSd(hw0, hw1);
        const imm8 = hw1 & 255;
        let addr = regs.sp;
        const buf = new ArrayBuffer(4);
        for (let i = 0; i < imm8; i++) {
          new DataView(buf).setUint32(0, core.chip.readUint32(addr), true);
          regs.s[sd + i] = new DataView(buf).getFloat32(0, true);
          addr = addr + 4 >>> 0;
        }
        regs.sp = regs.sp + imm8 * 4 >>> 0;
        return 2;
      }
      if ((hw0 & 65280) === 65024) {
        const cc = hw0 >>> 4 & 3;
        const sd = getSd(hw0, hw1);
        const sn = getSn(hw0, hw1);
        const sm = getSm(hw0, hw1);
        let condHolds;
        switch (cc) {
          case 0:
            condHolds = regs.Z;
            break;
          case 1:
            condHolds = regs.V;
            break;
          case 2:
            condHolds = regs.N === regs.V;
            break;
          default:
            condHolds = !regs.Z && regs.N === regs.V;
            break;
        }
        regs.s[sd] = condHolds ? regs.s[sn] : regs.s[sm];
        return 1;
      }
      return -1;
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/coprocessor.js
var require_coprocessor = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/coprocessor.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.coprocessorExecute = coprocessorExecute;
    var core_12 = require_core();
    var PIN_MASK = 1073741823;
    function coprocessorExecute(core, hw0, hw1) {
      const coproc = hw1 >>> 8 & 15;
      const access = core.ppb().cpacr >>> coproc * 2 & 3;
      if (access === 0) {
        core.ppb().cfsr |= 1 << 21;
        core.pendingFault = 0;
        return -1;
      }
      switch (coproc) {
        case 0:
          return cp0Gpioc(core, hw0, hw1);
        case 4:
        case 5:
          return cp45Dcp(core, hw0, hw1);
        case 7:
          return cp7Rcp(core, hw0, hw1);
        default:
          return -1;
      }
    }
    function isMrcMcr(hw0, hw1) {
      const top = hw0 >>> 12 & 15;
      return (top === 14 || top === 15) && (hw1 & 16) !== 0;
    }
    function writeMrcResult(core, Rt, value) {
      const v = value >>> 0;
      if (Rt === 15) {
        core.regs.xpsr = core.regs.xpsr & 268435455 | v & 4026531840;
      } else {
        core.regs.r[Rt] = v;
      }
    }
    function cp0Gpioc(core, hw0, hw1) {
      if (!isMrcMcr(hw0, hw1))
        return 1;
      const opc1 = hw0 >>> 5 & 7;
      const CRn = hw0 & 15;
      const opc2 = hw1 >>> 5 & 7;
      const CRm = hw1 & 15;
      const Rt = hw1 >>> 12 & 15;
      const isRead = (hw0 >>> 4 & 1) !== 0;
      const regs = core.regs;
      const isInput = opc1 === 2 || opc1 === 6;
      const isOe = opc1 === 1 || opc1 === 5;
      const isHi = opc1 >= 4;
      void isHi;
      const sio = core.chip.sio;
      const GPIO_OUT = 16;
      const GPIO_OUT_SET = 24;
      const GPIO_OUT_CLR = 32;
      const GPIO_OUT_XOR = 40;
      const GPIO_OE = 48;
      const GPIO_OE_SET = 56;
      const GPIO_OE_CLR = 64;
      const GPIO_OE_XOR = 72;
      const GPIO_IN = 4;
      const baseOffset = isInput ? GPIO_IN : isOe ? GPIO_OE : GPIO_OUT;
      const isBulk = CRn === 0 && CRm === 0;
      if (isBulk) {
        if (isRead) {
          if (isInput) {
            writeMrcResult(core, Rt, sio.readUint32(GPIO_IN, core.coreIndex) & PIN_MASK);
          } else if (!isHi) {
            writeMrcResult(core, Rt, sio.readUint32(baseOffset, core.coreIndex) & PIN_MASK);
          } else {
            writeMrcResult(core, Rt, 0);
          }
        } else {
          const val = regs.r[Rt] & PIN_MASK;
          if (!isInput && !isHi) {
            switch (opc2) {
              case 0:
                sio.writeUint32(baseOffset, val, core.coreIndex);
                break;
              case 1:
                sio.writeUint32(isOe ? GPIO_OE_SET : GPIO_OUT_SET, val, core.coreIndex);
                break;
              case 2:
                sio.writeUint32(isOe ? GPIO_OE_CLR : GPIO_OUT_CLR, val, core.coreIndex);
                break;
              case 3:
                sio.writeUint32(isOe ? GPIO_OE_XOR : GPIO_OUT_XOR, val, core.coreIndex);
                break;
            }
          }
        }
      } else {
        const pin = CRn << 4 | CRm;
        if (pin >= 30) {
          if (isRead)
            writeMrcResult(core, Rt, 0);
          return 1;
        }
        const bitMask = 1 << pin;
        if (isRead) {
          if (isInput) {
            writeMrcResult(core, Rt, sio.readUint32(GPIO_IN, core.coreIndex) >> pin & 1);
          } else {
            writeMrcResult(core, Rt, sio.readUint32(baseOffset, core.coreIndex) >> pin & 1);
          }
        } else {
          if (!isInput && !isHi) {
            switch (opc2) {
              case 4:
                if (regs.r[Rt] & 1) {
                  sio.writeUint32(isOe ? GPIO_OE_SET : GPIO_OUT_SET, bitMask, core.coreIndex);
                } else {
                  sio.writeUint32(isOe ? GPIO_OE_CLR : GPIO_OUT_CLR, bitMask, core.coreIndex);
                }
                break;
              case 5:
                sio.writeUint32(isOe ? GPIO_OE_SET : GPIO_OUT_SET, bitMask, core.coreIndex);
                break;
              case 6:
                sio.writeUint32(isOe ? GPIO_OE_CLR : GPIO_OUT_CLR, bitMask, core.coreIndex);
                break;
              case 7:
                sio.writeUint32(isOe ? GPIO_OE_XOR : GPIO_OUT_XOR, bitMask, core.coreIndex);
                break;
            }
          }
        }
      }
      return 1;
    }
    function f64ToI32Sat(d) {
      if (isNaN(d))
        return 0;
      if (d >= 2147483647)
        return 2147483647;
      if (d <= -2147483648)
        return -2147483648;
      return Math.trunc(d) | 0;
    }
    function f64ToU32Sat(d) {
      if (isNaN(d) || d < 0)
        return 0;
      if (d >= 4294967296)
        return 4294967295;
      return Math.trunc(d) >>> 0;
    }
    function cp45Dcp(core, hw0, hw1) {
      const st = core.ppb();
      if (isMrcMcr(hw0, hw1)) {
        const opc12 = hw0 >>> 5 & 7;
        if (opc12 !== 0)
          return 1;
        const opc22 = hw1 >>> 5 & 7;
        const CRm = hw1 & 15;
        const Rt = hw1 >>> 12 & 15;
        const isRead = (hw0 >>> 4 & 1) !== 0;
        const halfIdx = (CRm & 7) * 2 + (opc22 & 1);
        if (isRead) {
          writeMrcResult(core, Rt, st.dcpHalves[halfIdx] >>> 0);
        } else {
          st.dcpHalves[halfIdx] = core.regs.r[Rt] >>> 0;
        }
        return 1;
      }
      const opc1 = hw0 >>> 4 & 15;
      const opc2 = hw1 >>> 5 & 7;
      const Rd = hw1 >>> 12 & 7;
      const Rn = hw0 & 7;
      const Rm = hw1 & 7;
      const readDouble = (idx) => {
        const lo = st.dcpHalves[idx * 2] >>> 0;
        const hi = st.dcpHalves[idx * 2 + 1] >>> 0;
        const buf = new ArrayBuffer(8);
        const view = new DataView(buf);
        view.setUint32(0, lo, true);
        view.setUint32(4, hi, true);
        return view.getFloat64(0, true);
      };
      const writeDouble = (idx, val) => {
        const buf = new ArrayBuffer(8);
        const view = new DataView(buf);
        view.setFloat64(0, val, true);
        st.dcpHalves[idx * 2] = view.getUint32(0, true);
        st.dcpHalves[idx * 2 + 1] = view.getUint32(4, true);
      };
      switch (opc1) {
        case 0: {
          const a = readDouble(Rn);
          const b = readDouble(Rm);
          let result;
          switch (opc2) {
            case 0:
              result = a + b;
              break;
            case 1:
              result = a - b;
              break;
            case 2:
              result = a * b;
              break;
            case 3:
              result = a / b;
              break;
            case 4:
              result = a < 0 ? NaN : Math.sqrt(a);
              break;
            // dsqrt (unary, uses Rn)
            default:
              return 1;
          }
          writeDouble(Rd, result);
          updateDcpStatus(st, result);
          return opc2 === 3 ? 18 : opc2 === 4 ? 28 : opc2 === 2 ? 5 : 4;
        }
        case 1: {
          const a = readDouble(Rn);
          const b = readDouble(Rm);
          let eq = false;
          switch (opc2) {
            case 0:
              eq = a === b;
              break;
            case 1:
              eq = a < b;
              break;
            case 2:
              eq = a <= b;
              break;
            case 3:
              eq = a > b;
              break;
            case 4:
              eq = a >= b;
              break;
            default:
              return 1;
          }
          st.dcpStatus = eq ? 1 : 0;
          return 4;
        }
        case 2: {
          switch (opc2) {
            case 0: {
              const r = st.dcpHalves[Rn * 2] | 0;
              writeDouble(Rd, r);
              updateDcpStatus(st, r);
              return 4;
            }
            case 1: {
              const r = st.dcpHalves[Rn * 2] >>> 0;
              writeDouble(Rd, r);
              updateDcpStatus(st, r);
              return 4;
            }
            case 2: {
              const d = readDouble(Rn);
              st.dcpHalves[Rd * 2] = f64ToI32Sat(d) >>> 0;
              st.dcpHalves[Rd * 2 + 1] = 0;
              updateDcpStatus(st, d);
              return 4;
            }
            case 3: {
              const d = readDouble(Rn);
              st.dcpHalves[Rd * 2] = f64ToU32Sat(d);
              st.dcpHalves[Rd * 2 + 1] = 0;
              updateDcpStatus(st, d);
              return 4;
            }
            case 4: {
              const d = readDouble(Rn);
              const buf = new ArrayBuffer(4);
              new DataView(buf).setFloat32(0, d, true);
              const f32bits = new DataView(buf).getUint32(0, true);
              st.dcpHalves[Rd * 2] = f32bits;
              st.dcpHalves[Rd * 2 + 1] = 0;
              updateDcpStatus(st, new DataView(buf).getFloat32(0, true));
              return 4;
            }
            case 5: {
              const buf = new ArrayBuffer(4);
              new DataView(buf).setUint32(0, st.dcpHalves[Rn * 2], true);
              const r = new DataView(buf).getFloat32(0, true);
              writeDouble(Rd, r);
              updateDcpStatus(st, r);
              return 4;
            }
            default:
              return 1;
          }
        }
        case 3: {
          if (opc2 === 0) {
            st.dcpHalves[Rd * 2] = st.dcpStatus;
            st.dcpHalves[Rd * 2 + 1] = 0;
          } else if (opc2 === 1) {
            st.dcpStatus = 0;
          }
          return 1;
        }
        default:
          return 1;
      }
    }
    var signBuf = new ArrayBuffer(8);
    var signView = new DataView(signBuf);
    function isSignNegative(val) {
      signView.setFloat64(0, val, true);
      return (signView.getUint32(4, true) & 2147483648) !== 0;
    }
    function updateDcpStatus(st, val) {
      let s = 0;
      if (val === 0)
        s |= 1;
      if (isSignNegative(val))
        s |= 2;
      if (!isNaN(val) && !isFinite(val))
        s |= 4;
      if (isNaN(val))
        s |= 8;
      st.dcpStatus = s;
    }
    function cp7Rcp(core, hw0, hw1) {
      const st = core.ppb();
      const hw0Hi = hw0 >>> 8 & 255;
      const isMcrrMrrc = hw0Hi === 236 || hw0Hi === 252;
      if (isMcrrMrrc) {
        return cp7McrrMrrc(core, hw0, hw1);
      }
      if (!isMrcMcr(hw0, hw1)) {
        const opc12 = hw0 >>> 4 & 15;
        const opc22 = hw1 >>> 5 & 7;
        if (opc12 === 0 && opc22 === 1) {
          core.pendingFault = 3;
        }
        return 1;
      }
      const opc1 = hw0 >>> 5 & 7;
      const opc2 = hw1 >>> 5 & 7;
      const CRn = hw0 & 15;
      const CRm = hw1 & 15;
      const Rt = hw1 >>> 12 & 15;
      const isRead = (hw0 >>> 4 & 1) !== 0;
      const imm = CRn << 4 | CRm;
      const regs = core.regs;
      switch (opc1) {
        case 0:
          if (opc2 === 1) {
            if (isRead) {
              const salt = st.rcpSaltValid ? st.rcpSalt : 0;
              writeMrcResult(core, Rt, (salt ^ 3735928559) >>> 0);
            } else {
              const salt = st.rcpSaltValid ? st.rcpSalt : 0;
              if (regs.r[Rt] !== (salt ^ 3735928559) >>> 0) {
                core.pendingFault = 3;
              }
            }
          }
          return 1;
        case 1:
          if (isRead && Rt === 15 && opc2 === 0 && CRn === 0 && CRm === 0) {
            const n = st.rcpSaltValid ? 2147483648 : 0;
            regs.xpsr = regs.xpsr & 268435455 | n;
          } else if (!isRead && opc2 === 0 && CRn === 0 && CRm === 0) {
            const v = regs.r[Rt] >>> 0;
            if (v !== 2768282880 && v !== 12779715)
              core.pendingFault = 3;
          }
          return 1;
        case 2:
          if (!isRead && opc2 === 0 && CRn === 0 && CRm === 0) {
            if (regs.r[Rt] >>> 0 !== 2768282880)
              core.pendingFault = 3;
          }
          return 1;
        case 3:
          if (!isRead && opc2 === 1 && CRn === 0 && CRm === 0) {
            if (regs.r[Rt] >>> 0 !== 12779715)
              core.pendingFault = 3;
          }
          return 1;
        case 4:
          if (!isRead && opc2 === 0) {
            st.rcpCount = imm;
          }
          return 1;
        case 5:
          if (!isRead && opc2 === 1) {
            if (st.rcpCount !== imm) {
              core.pendingFault = 3;
            } else {
              st.rcpCount = st.rcpCount + 1 & 255;
            }
          }
          return 1;
        default:
          return 1;
      }
    }
    function cp7McrrMrrc(core, hw0, hw1) {
      if ((hw0 & 16) !== 0)
        return 1;
      const opc1 = hw1 >>> 4 & 15;
      const CRm = hw1 & 15;
      const Rt = hw1 >>> 12 & 15;
      const Rt2 = hw0 & 15;
      const regs = core.regs;
      switch (opc1) {
        case 7:
          if (CRm === 0) {
            if (regs.r[Rt] !== regs.r[Rt2]) {
              core.pendingFault = core_12.Fault.Nmi;
            }
          }
          return 1;
        case 8: {
          const states = core.chip.ppb.coreState;
          const target = states[CRm & 1];
          if (target.rcpSaltValid) {
            core.pendingFault = core_12.Fault.Nmi;
          } else {
            target.rcpSalt = regs.r[Rt];
            target.rcpSaltValid = true;
          }
          return 1;
        }
        default:
          return 1;
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/execute-thumb32.js
var require_execute_thumb32 = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/execute-thumb32.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.isThumb32 = isThumb32;
    exports2.thumbExpandImm = thumbExpandImm;
    exports2.thumbExpandImmC = thumbExpandImmC;
    exports2.executeThumb32 = executeThumb32;
    var conditions_12 = require_conditions();
    var execute_fpu_1 = require_execute_fpu();
    var coprocessor_1 = require_coprocessor();
    function dispatchCoprocessor(core, hw0, hw1) {
      const coproc = hw1 >>> 8 & 15;
      if (coproc === 10 || coproc === 11) {
        const result = (0, execute_fpu_1.fpuExecute)(core, hw0, hw1);
        if (result < 0 && core.ppb().cfsr & 1 << 21) {
          core.pendingFault = 0;
        }
        return result;
      }
      if (coproc === 0 || coproc === 4 || coproc === 5 || coproc === 7) {
        const result = (0, coprocessor_1.coprocessorExecute)(core, hw0, hw1);
        if (core.pendingFault === 3 && !core.regs.inHandlerMode()) {
          const f = core.pendingFault;
          core.pendingFault = null;
          core.deliverFault(f);
        }
        return result < 0 ? 1 : result;
      }
      return -1;
    }
    function isThumb32(hw0) {
      return (hw0 & 57344) === 57344 && (hw0 & 6144) !== 0;
    }
    function thumbExpandImm(imm12) {
      return thumbExpandImmC(imm12, false)[0];
    }
    function thumbExpandImmC(imm12, carryIn) {
      if ((imm12 & 3072) === 0) {
        const imm8 = imm12 & 255;
        let val2;
        switch (imm12 >>> 8 & 3) {
          case 0:
            val2 = imm8;
            break;
          case 1:
            val2 = imm8 << 16 | imm8;
            break;
          case 2:
            val2 = imm8 << 24 | imm8 << 8;
            break;
          default:
            val2 = imm8 << 24 | imm8 << 16 | imm8 << 8 | imm8;
            break;
        }
        return [val2 >>> 0, carryIn];
      }
      const unrotated = 128 | imm12 & 127;
      const ror = imm12 >>> 7 & 31;
      const val = (unrotated >>> ror | unrotated << 32 - ror) >>> 0;
      return [val, (val & 2147483648) !== 0];
    }
    function signExtend(value, bits) {
      const shift = 32 - bits;
      return value << shift >> shift;
    }
    function mul64(a, b) {
      const aLo = a & 65535;
      const aHi = a >>> 16;
      const bLo = b & 65535;
      const bHi = b >>> 16;
      const ll = aLo * bLo;
      const lh = aLo * bHi;
      const hl = aHi * bLo;
      const hh = aHi * bHi;
      const mid = (ll >>> 16) + (lh & 65535) + (hl & 65535);
      const lo = ll & 65535 | mid << 16;
      const hi = hh + (lh >>> 16) + (hl >>> 16) + (mid >>> 16);
      return [hi >>> 0, lo >>> 0];
    }
    function mul64Signed(a, b) {
      const sa = a | 0;
      const sb = b | 0;
      const negate = sa < 0 !== sb < 0;
      const [hi, lo] = mul64(sa < 0 ? -sa : sa, sb < 0 ? -sb : sb);
      if (!negate)
        return [hi, lo];
      const nlo = ~lo + 1 >>> 0;
      const nhi = (~hi >>> 0) + (lo === 0 ? 1 : 0) >>> 0;
      return [nhi, nlo];
    }
    function executeThumb32(core, opcodePC, hw0, hw1) {
      const regs = core.regs;
      let deltaCycles = 1;
      const group = hw0 & 63488;
      if (hw0 === 59775 && hw1 === 59775) {
        core.secure = true;
        return 1;
      }
      if ((hw0 & 65520) === 59456 && (hw1 & 61503) === 61440) {
        const rt = hw1 >>> 8 & 15;
        regs.r[rt] = core.secure ? 4194304 : 0;
        return 1;
      }
      const addWithFlags = (a, b) => {
        const usum = a + b >>> 0;
        const ssum = (a | 0) + (b | 0);
        const r = a + b;
        regs.N = (r & 2147483648) !== 0;
        regs.Z = (r & 4294967295) === 0;
        regs.C = r !== usum;
        regs.V = (r | 0) !== ssum;
        return r & 4294967295;
      };
      const subWithFlags = (a, b) => {
        const r = a - b >>> 0;
        regs.N = (r & 2147483648) !== 0;
        regs.Z = r === 0;
        regs.C = a >>> 0 >= b >>> 0;
        regs.V = !!(r & 2147483648) && !(a & 2147483648) && !!(b & 2147483648) || !(r & 2147483648) && !!(a & 2147483648) && !(b & 2147483648);
        return r;
      };
      const writeRd = (rd, value) => {
        if (rd === 15) {
          regs.pc = (value & ~1) >>> 0;
          deltaCycles++;
        } else {
          regs.r[rd] = value >>> 0;
        }
      };
      if (group === 61440) {
        if (hw0 === 62447) {
          const rd = hw1 >>> 8 & 15;
          const sysm = hw1 & 255;
          const value = readSpecialRegister(core, sysm);
          if (rd !== 15)
            regs.r[rd] = value >>> 0;
          return 2;
        }
        if ((hw0 & 65520) === 62336 && (hw1 & 65280) === 34816) {
          const rn = hw0 & 15;
          const sysm = hw1 & 255;
          writeSpecialRegister(core, sysm, regs.r[rn]);
          return 2;
        }
        if (hw0 === 62399) {
          const op2 = hw1 >>> 4 & 15;
          if (op2 <= 2)
            return 1;
          if (op2 >= 4 && op2 <= 6)
            return 2;
          return -1;
        }
        if ((hw1 & 32768) !== 0) {
          return dispatchLongBranch(core, opcodePC, hw0, hw1);
        }
        if ((hw0 & 512) === 0) {
          return dispatchDpModifiedImm(core, hw0, hw1);
        }
        return dispatchDpPlainImm(core, hw0, hw1);
      }
      if (group === 59392) {
        const sub = hw0 >>> 9 & 3;
        if (sub === 0 && (hw0 & 64) === 0) {
          const writeback = (hw0 & 32) !== 0;
          const isLoad = (hw0 & 16) !== 0;
          const op = hw0 >>> 7 & 3;
          const rn = hw0 & 15;
          const list = hw1 & 65535;
          let count = 0;
          for (let i = 0; i < 16; i++)
            if (list & 1 << i)
              count++;
          let addr;
          if (op === 1) {
            addr = regs.r[rn] >>> 0;
          } else if (op === 2) {
            addr = regs.r[rn] - 4 * count >>> 0;
          } else {
            return -1;
          }
          if (writeback && (!isLoad || (list & 1 << rn) === 0)) {
            regs.r[rn] = op === 1 ? regs.r[rn] + 4 * count >>> 0 : regs.r[rn] - 4 * count >>> 0;
          }
          for (let i = 0; i < 16; i++) {
            if (list & 1 << i) {
              if (isLoad) {
                const val = core.chip.readUint32(addr) >>> 0;
                if (i === 15)
                  core.bxWritePC(val);
                else
                  regs.r[i] = val;
              } else {
                core.chip.writeUint32(addr, regs.r[i]);
              }
              addr = addr + 4 >>> 0;
              deltaCycles++;
            }
          }
          return deltaCycles;
        }
        if (sub === 0 && (hw0 & 64) !== 0 && (hw0 & 256) === 0 && [4, 5, 12, 13].includes(hw0 >>> 4 & 15)) {
          const op1 = hw0 >>> 4 & 15;
          const rn = hw0 & 15;
          const base = regs.r[rn] >>> 0;
          if (op1 === 5) {
            const rt2 = hw1 >>> 12 & 15;
            regs.r[rt2] = core.chip.readUint32(base) >>> 0;
            return 2;
          }
          if (op1 === 4) {
            const rt2 = hw1 >>> 12 & 15;
            const rd = hw1 >>> 8 & 15;
            core.chip.writeUint32(base, regs.r[rt2]);
            regs.r[rd] = 0;
            return 2;
          }
          const rtOrRd = hw1 >>> 12 & 15;
          if (op1 === 13 && rtOrRd === 15) {
            const isHalf = (hw1 & 16) !== 0;
            const rm = hw1 & 15;
            const rmVal = regs.r[rm] >>> 0;
            const tblAddr = isHalf ? base + (rmVal << 1) >>> 0 : base + rmVal >>> 0;
            const halfOffset = isHalf ? core.readUint16Unaligned(tblAddr) : core.chip.readUint8(tblAddr);
            core.bxWritePC(opcodePC + 4 + halfOffset * 2 >>> 0);
            return 3;
          }
          const subOp = hw1 >>> 4 & 15;
          if (op1 === 13) {
            const rt2 = rtOrRd;
            switch (subOp) {
              case 4:
              case 12:
                regs.r[rt2] = core.chip.readUint8(base);
                break;
              case 5:
              case 13:
                regs.r[rt2] = core.chip.readUint16(base) >>> 0;
                break;
              default:
                regs.r[rt2] = core.chip.readUint32(base) >>> 0;
            }
            return 2;
          }
          const isExStore = subOp === 4 || subOp === 5 || subOp === 12 || subOp === 13 || subOp === 14;
          const rt = rtOrRd;
          switch (subOp) {
            case 4:
            case 8:
              core.chip.writeUint8(base, regs.r[rt] & 255);
              break;
            case 5:
            case 9:
              core.chip.writeUint16(base, regs.r[rt] & 65535);
              break;
            default:
              core.chip.writeUint32(base, regs.r[rt]);
          }
          if (isExStore)
            regs.r[hw1 & 15] = 0;
          return 2;
        }
        if (sub === 0 && (hw0 & 64) !== 0) {
          const isStore = (hw0 & 16) === 0;
          const p = (hw0 & 256) !== 0;
          const u = (hw0 & 128) !== 0;
          const w = (hw0 & 32) !== 0;
          const rn = hw0 & 15;
          const rt = hw1 >>> 12 & 15;
          const rt2 = hw1 >>> 8 & 15;
          const imm8 = hw1 & 255;
          const offset = imm8 << 2;
          const base = rn === 15 ? opcodePC + 4 & ~3 : regs.r[rn];
          const offsetAddr = u ? base + offset >>> 0 : base - offset >>> 0;
          const addr = p ? offsetAddr : base;
          if (isStore) {
            core.chip.writeUint32(addr, regs.r[rt]);
            core.chip.writeUint32(addr + 4 >>> 0, regs.r[rt2]);
          } else {
            regs.r[rt] = core.chip.readUint32(addr) >>> 0;
            regs.r[rt2] = core.chip.readUint32(addr + 4 >>> 0) >>> 0;
          }
          if (w && rn !== 15) {
            regs.r[rn] = offsetAddr;
          }
          return 3;
        }
        if (sub === 1) {
          return dispatchDpShiftedReg(core, hw0, hw1);
        }
        if (sub === 2) {
          const coproc = hw1 >>> 8 & 15;
          if (coproc === 10 || coproc === 11 || coproc === 0 || coproc === 4 || coproc === 5 || coproc === 7) {
            return dispatchCoprocessor(core, hw0, hw1);
          }
          return -1;
        }
        return dispatchCoprocessor(core, hw0, hw1);
      }
      if (group === 63488) {
        const prefix = hw0 & 65280;
        if (prefix === 63488 || prefix === 63744) {
          return dispatchLoadStoreSingle(core, opcodePC, hw0, hw1);
        }
        if (prefix === 64e3) {
          return dispatchDpRegister(core, hw0, hw1);
        }
        if (prefix === 64256) {
          return dispatchMultiply(core, hw0, hw1);
        }
        if (prefix === 60928 || prefix === 61184 || prefix === 65024 || prefix === 65280) {
          return dispatchCoprocessor(core, hw0, hw1);
        }
        if (prefix === 60416 || prefix === 60672 || prefix === 64512 || prefix === 64768) {
          return dispatchCoprocessor(core, hw0, hw1);
        }
        return -1;
      }
      return -1;
    }
    function writeDpResult(core, rd, value) {
      if (rd === 15) {
        core.bxWritePC(value >>> 0);
      } else {
        core.regs.r[rd] = value >>> 0;
      }
    }
    function dispatchDpModifiedImm(core, hw0, hw1) {
      const regs = core.regs;
      const op = hw0 >>> 5 & 15;
      const sBit = (hw0 & 16) !== 0;
      const rn = hw0 & 15;
      const rd = hw1 >>> 8 & 15;
      const i = hw0 >>> 10 & 1;
      const imm3 = hw1 >>> 12 & 7;
      const imm8 = hw1 & 255;
      const imm12 = i << 11 | imm3 << 8 | imm8;
      const [imm, teCarry] = thumbExpandImmC(imm12, regs.C);
      const rnVal = rn === 15 ? regs.pc : regs.r[rn];
      const writeLogical = (result, isTest) => {
        if (!isTest)
          writeDpResult(core, rd, result);
        if (sBit) {
          regs.setNZ(result);
          regs.C = teCarry;
        }
      };
      switch (op) {
        case 0:
          writeLogical((rnVal & imm) >>> 0, sBit && rd === 15);
          return 1;
        case 1:
          writeLogical((rnVal & ~imm) >>> 0, false);
          return 1;
        case 2:
          writeLogical(rn === 15 ? imm >>> 0 : (rnVal | imm) >>> 0, false);
          return 1;
        case 3:
          writeLogical(rn === 15 ? ~imm >>> 0 : (rnVal | ~imm) >>> 0, false);
          return 1;
        case 4:
          writeLogical((rnVal ^ imm) >>> 0, sBit && rd === 15);
          return 1;
        case 8: {
          const result = addSubFlags(core, rnVal, imm, true, sBit);
          if (!(sBit && rd === 15))
            writeDpResult(core, rd, result);
          return 1;
        }
        case 10:
          writeDpResult(core, rd, addSubFlags(core, rnVal, imm + (regs.C ? 1 : 0), true, sBit));
          return 1;
        case 11:
          writeDpResult(core, rd, addSubFlags(core, rnVal, imm + (regs.C ? 0 : 1), false, sBit));
          return 1;
        case 13: {
          const result = addSubFlags(core, rnVal, imm, false, sBit);
          if (!(sBit && rd === 15))
            writeDpResult(core, rd, result);
          return 1;
        }
        case 14:
          writeDpResult(core, rd, addSubFlags(core, imm, rnVal, false, sBit));
          return 1;
        default:
          return -1;
      }
    }
    function dispatchDpPlainImm(core, hw0, hw1) {
      const regs = core.regs;
      const opField = hw0 >>> 4 & 31;
      const i = hw0 >>> 10 & 1;
      const rn = hw0 & 15;
      const rd = hw1 >>> 8 & 15;
      const imm3 = hw1 >>> 12 & 7;
      const imm8 = hw1 & 255;
      if (opField === 4 || opField === 12) {
        const isMovt = opField === 12;
        const imm4 = rn;
        const imm16 = (i << 11 | imm4 << 12 | imm3 << 8 | imm8) & 65535;
        if (isMovt) {
          regs.r[rd] = (regs.r[rd] & 65535 | imm16 << 16) >>> 0;
        } else {
          regs.r[rd] = imm16;
        }
        return 1;
      }
      if (opField === 0) {
        const imm12 = i << 11 | imm3 << 8 | imm8;
        const base = rn === 15 ? regs.pc : regs.r[rn];
        regs.r[rd] = base + imm12 >>> 0;
        return 1;
      }
      if (opField === 10) {
        const imm12 = i << 11 | imm3 << 8 | imm8;
        const base = rn === 15 ? regs.pc : regs.r[rn];
        regs.r[rd] = base - imm12 >>> 0;
        return 1;
      }
      if (opField === 20 || opField === 28) {
        const isUnsigned = opField === 28;
        const imm2 = hw1 >>> 6 & 3;
        const widthMinus1 = hw1 & 31;
        const lsb = imm3 << 2 | imm2;
        const width = widthMinus1 + 1;
        const value = regs.r[rn];
        const extracted = width >= 32 ? value : value >>> lsb & (1 << width) - 1;
        regs.r[rd] = isUnsigned ? extracted >>> 0 : width >= 32 ? extracted : extracted << 32 - width >> 32 - width >>> 0;
        return 1;
      }
      if (opField === 22) {
        const imm2 = hw1 >>> 6 & 3;
        const msb = hw1 & 31;
        const lsb = imm3 << 2 | imm2;
        if (msb >= lsb) {
          const width = msb - lsb + 1;
          const mask = (width >= 32 ? 4294967295 : (1 << width) - 1 << lsb) >>> 0;
          const insertVal = rn === 15 ? 0 : regs.r[rn] << lsb & mask;
          regs.r[rd] = (regs.r[rd] & ~mask | insertVal) >>> 0;
        }
        return 1;
      }
      if (opField === 16 || opField === 18 || opField === 24 || opField === 26) {
        const isUnsigned = (opField & 8) !== 0;
        const isAsr = (opField & 2) !== 0;
        const rmReg = hw0 & 15;
        const rdSat = hw1 >>> 8 & 15;
        const satImm = hw1 & 31;
        const satWidth = satImm + 1;
        const imm2sat = hw1 >>> 6 & 3;
        const shiftAmt = imm3 << 2 | imm2sat;
        let val = regs.r[rmReg] | 0;
        if (shiftAmt > 0) {
          val = isAsr ? val >> shiftAmt : val << shiftAmt;
        }
        if (isUnsigned) {
          const max = satWidth >= 32 ? 4294967295 : (1 << satWidth) - 1 >>> 0;
          if (val < 0) {
            regs.r[rdSat] = 0;
            regs.setQ();
          } else if (val >>> 0 > max) {
            regs.r[rdSat] = max;
            regs.setQ();
          } else {
            regs.r[rdSat] = val >>> 0;
          }
        } else {
          const maxPos = satWidth >= 32 ? 2147483647 : (1 << satWidth - 1) - 1;
          const minNeg = satWidth >= 32 ? -2147483648 : -(1 << satWidth - 1);
          if (val > maxPos) {
            regs.r[rdSat] = maxPos >>> 0;
            regs.setQ();
          } else if (val < minNeg) {
            regs.r[rdSat] = minNeg >>> 0;
            regs.setQ();
          } else {
            regs.r[rdSat] = val >>> 0;
          }
        }
        return 1;
      }
      return -1;
    }
    function dispatchLongBranch(core, opcodePC, hw0, hw1) {
      const regs = core.regs;
      const s = hw0 >>> 10 & 1;
      const pc4 = opcodePC + 4 >>> 0;
      const j1 = hw1 >>> 13 & 1;
      const j2 = hw1 >>> 11 & 1;
      const imm11 = hw1 & 2047;
      if ((hw1 >>> 14 & 1) === 1) {
        const i1 = j1 ^ s ^ 1;
        const i2 = j2 ^ s ^ 1;
        const imm10 = hw0 & 1023;
        const imm25 = s << 24 | i1 << 23 | i2 << 22 | imm10 << 12 | imm11 << 1;
        const offset2 = signExtend(imm25, 25);
        regs.lr = (pc4 | 1) >>> 0;
        regs.pc = pc4 + offset2 >>> 0;
        core.blTaken(core, false);
        return 4;
      }
      if ((hw1 >>> 12 & 1) === 1) {
        const i1 = j1 ^ s ^ 1;
        const i2 = j2 ^ s ^ 1;
        const imm10 = hw0 & 1023;
        const imm25 = s << 24 | i1 << 23 | i2 << 22 | imm10 << 12 | imm11 << 1;
        const offset2 = signExtend(imm25, 25);
        regs.pc = pc4 + offset2 >>> 0;
        return 3;
      }
      const cond = hw0 >>> 6 & 15;
      if ((cond & 14) === 14) {
        return -1;
      }
      const imm6 = hw0 & 63;
      const imm21 = s << 20 | j2 << 19 | j1 << 18 | imm6 << 12 | imm11 << 1;
      const offset = signExtend(imm21, 21);
      if ((0, conditions_12.conditionPassed)(regs, cond)) {
        regs.pc = pc4 + offset >>> 0;
      }
      return 1;
    }
    function dispatchDpShiftedReg(core, hw0, hw1) {
      const regs = core.regs;
      const op = hw0 >>> 5 & 15;
      const setFlags = (hw0 & 16) !== 0;
      const rn = hw0 & 15;
      const rd = hw1 >>> 8 & 15;
      const rm = hw1 & 15;
      const imm3 = hw1 >>> 12 & 7;
      const imm2 = hw1 >>> 6 & 3;
      const shiftType = hw1 >>> 4 & 3;
      const shiftAmt = imm3 << 2 | imm2;
      const rnVal = rn === 15 ? regs.pc : regs.r[rn];
      const rmVal = regs.r[rm];
      let shifted = 0;
      let shiftCarry = regs.C;
      switch (shiftType) {
        case 0:
          if (shiftAmt === 0) {
            shifted = rmVal;
          } else {
            shifted = rmVal << shiftAmt >>> 0;
            shiftCarry = (rmVal >>> 32 - shiftAmt & 1) !== 0;
          }
          break;
        case 1:
          if (shiftAmt === 0) {
            shifted = 0;
            shiftCarry = rmVal >>> 31 !== 0;
          } else {
            shifted = rmVal >>> shiftAmt;
            shiftCarry = (rmVal >>> shiftAmt - 1 & 1) !== 0;
          }
          break;
        case 2:
          if (shiftAmt === 0) {
            shifted = (rmVal | 0) >> 31 >>> 0;
            shiftCarry = rmVal >>> 31 !== 0;
          } else {
            shifted = (rmVal | 0) >> shiftAmt >>> 0;
            shiftCarry = ((rmVal | 0) >> shiftAmt - 1 & 1) !== 0;
          }
          break;
        default:
          if (shiftAmt === 0) {
            shifted = ((regs.C ? 2147483648 : 0) | rmVal >>> 1) >>> 0;
            shiftCarry = (rmVal & 1) !== 0;
          } else {
            const r = shiftAmt & 31;
            shifted = r === 0 ? rmVal >>> 0 : (rmVal >>> r | rmVal << 32 - r) >>> 0;
            shiftCarry = shifted >>> 31 !== 0;
          }
          break;
      }
      const writeLogical = (result, isTest) => {
        if (!isTest)
          writeDpResult(core, rd, result);
        if (setFlags) {
          regs.setNZ(result);
          regs.C = shiftCarry;
        }
      };
      switch (op) {
        case 0:
          writeLogical((rnVal & shifted) >>> 0, setFlags && rd === 15);
          return 1;
        case 1:
          writeLogical((rnVal & ~shifted) >>> 0, false);
          return 1;
        case 2:
          writeLogical(rn === 15 ? shifted >>> 0 : (rnVal | shifted) >>> 0, false);
          return 1;
        case 3:
          writeLogical(rn === 15 ? ~shifted >>> 0 : (rnVal | ~shifted) >>> 0, false);
          return 1;
        case 4:
          writeLogical((rnVal ^ shifted) >>> 0, setFlags && rd === 15);
          return 1;
        case 8: {
          const result = addSubFlags(core, rnVal, shifted, true, setFlags);
          if (!(setFlags && rd === 15))
            writeDpResult(core, rd, result);
          return 1;
        }
        case 10:
          writeDpResult(core, rd, addSubFlags(core, rnVal, shifted + (regs.C ? 1 : 0), true, setFlags));
          return 1;
        case 11:
          writeDpResult(core, rd, addSubFlags(core, rnVal, shifted + (regs.C ? 0 : 1), false, setFlags));
          return 1;
        case 13: {
          const result = addSubFlags(core, rnVal, shifted, false, setFlags);
          if (!(setFlags && rd === 15))
            writeDpResult(core, rd, result);
          return 1;
        }
        case 14:
          writeDpResult(core, rd, addSubFlags(core, shifted, rnVal, false, setFlags));
          return 1;
        default:
          return -1;
      }
    }
    function addSubFlags(core, a, b, isAdd, setFlags = true) {
      const regs = core.regs;
      if (isAdd) {
        const usum = a + b >>> 0;
        const ssum = (a | 0) + (b | 0);
        const r2 = a + b;
        if (setFlags) {
          regs.N = (r2 & 2147483648) !== 0;
          regs.Z = (r2 & 4294967295) === 0;
          regs.C = r2 !== usum;
          regs.V = (r2 | 0) !== ssum;
        }
        return r2 & 4294967295;
      }
      const r = a - b >>> 0;
      if (setFlags) {
        regs.N = (r & 2147483648) !== 0;
        regs.Z = r === 0;
        regs.C = a >>> 0 >= b >>> 0;
        regs.V = !!(r & 2147483648) && !(a & 2147483648) && !!(b & 2147483648) || !(r & 2147483648) && !!(a & 2147483648) && !(b & 2147483648);
      }
      return r;
    }
    function dispatchLoadStoreSingle(core, opcodePC, hw0, hw1) {
      const regs = core.regs;
      const rn = hw0 & 15;
      const rt = hw1 >>> 12 & 15;
      const isT3 = (hw0 & 128) !== 0;
      const sizeBits = hw0 >>> 5 & 3;
      const isLoad = (hw0 & 16) !== 0;
      const sBit = hw0 >>> 8 & 1;
      const size = sizeBits === 0 ? sBit && isLoad ? "sb" : "b" : sizeBits === 1 ? sBit && isLoad ? "sh" : "h" : "w";
      let addr;
      let wbAddr = -1;
      if (isT3) {
        const imm12 = hw1 & 4095;
        const base = rn === 15 ? (opcodePC + 4 & ~3) >>> 0 : regs.r[rn];
        addr = base + imm12 >>> 0;
      } else if (rn === 15) {
        const imm12 = hw1 & 4095;
        const base = (opcodePC + 4 & ~3) >>> 0;
        addr = base - imm12 >>> 0;
      } else {
        const base = regs.r[rn];
        let offset;
        if ((hw1 & 2048) === 0) {
          const rm = hw1 & 15;
          const imm2 = hw1 >>> 4 & 3;
          const rmVal = regs.r[rm] >>> 0;
          offset = rmVal << imm2 >>> 0;
          addr = (base + offset & 4294967295) >>> 0;
        } else {
          const p = hw1 >>> 10 & 1;
          const u = hw1 >>> 9 & 1;
          const w = hw1 >>> 8 & 1;
          offset = u ? hw1 & 255 : -(hw1 & 255);
          if (p === 0) {
            addr = base;
            wbAddr = (base + offset & 4294967295) >>> 0;
          } else {
            addr = (base + offset & 4294967295) >>> 0;
            if (w !== 0)
              wbAddr = addr;
          }
        }
      }
      if (isLoad) {
        switch (size) {
          case "w":
            regs.r[rt] = core.readUint32Unaligned(addr);
            break;
          case "h":
            regs.r[rt] = core.readUint16Unaligned(addr);
            break;
          case "b":
            regs.r[rt] = core.chip.readUint8(addr);
            break;
          case "sb":
            regs.r[rt] = core.chip.readUint8(addr) << 24 >> 24 >>> 0;
            break;
          case "sh":
            regs.r[rt] = core.readUint16Unaligned(addr) << 16 >> 16 >>> 0;
            break;
        }
      } else {
        switch (size) {
          case "w":
            core.writeUint32Unaligned(addr, regs.r[rt]);
            break;
          case "h":
            core.writeUint16Unaligned(addr, regs.r[rt] & 65535);
            break;
          case "b":
            core.chip.writeUint8(addr, regs.r[rt] & 255);
            break;
        }
      }
      if (wbAddr >= 0 && rn !== 15)
        regs.r[rn] = wbAddr >>> 0;
      return 2;
    }
    function dispatchDpRegister(core, hw0, hw1) {
      const regs = core.regs;
      const rn = hw0 & 15;
      const rd = hw1 >>> 8 & 15;
      const rm = hw1 & 15;
      if ((hw0 & 128) === 0 && (hw1 & 240) === 0) {
        const stype = hw0 >>> 5 & 3;
        const setFlags = (hw0 & 16) !== 0;
        const shift = regs.r[rm] & 255;
        const value = regs.r[rn];
        let result = value;
        let carry = regs.C;
        switch (stype) {
          case 0:
            if (shift === 0) {
              result = value;
            } else if (shift < 32) {
              result = value << shift >>> 0;
              carry = (value >>> 32 - shift & 1) !== 0;
            } else if (shift === 32) {
              result = 0;
              carry = (value & 1) !== 0;
            } else {
              result = 0;
              carry = false;
            }
            break;
          case 1:
            if (shift === 0) {
              result = value;
            } else if (shift < 32) {
              result = value >>> shift;
              carry = (value >>> shift - 1 & 1) !== 0;
            } else if (shift === 32) {
              result = 0;
              carry = value >>> 31 !== 0;
            } else {
              result = 0;
              carry = false;
            }
            break;
          case 2:
            if (shift === 0) {
              result = value;
            } else if (shift < 32) {
              result = (value | 0) >> shift >>> 0;
              carry = ((value | 0) >> shift - 1 & 1) !== 0;
            } else {
              result = (value | 0) >> 31 >>> 0;
              carry = (value & 2147483648) !== 0;
            }
            break;
          default: {
            if (shift === 0) {
              result = value;
            } else {
              const eff = shift & 31;
              if (eff === 0) {
                result = value;
                carry = value >>> 31 !== 0;
              } else {
                result = (value >>> eff | value << 32 - eff) >>> 0;
                carry = result >>> 31 !== 0;
              }
            }
            break;
          }
        }
        result = result >>> 0;
        regs.r[rd] = result;
        if (setFlags) {
          regs.setNZ(result);
          regs.C = carry;
        }
        return 1;
      }
      if ((hw0 & 65520) === 64144) {
        const input = regs.r[rm];
        const sel = hw1 & 240;
        let result;
        switch (sel) {
          case 128:
            result = ((input & 255) << 24 | (input >>> 8 & 255) << 16 | (input >>> 16 & 255) << 8 | input >>> 24 & 255) >>> 0;
            break;
          case 144:
            result = ((input >>> 16 & 255) << 24 | (input >>> 24 & 255) << 16 | (input & 255) << 8 | input >>> 8 & 255) >>> 0;
            break;
          case 160:
            {
              let v = input >>> 0;
              let r = 0;
              for (let i = 0; i < 32; i++) {
                r = (r << 1 | v & 1) >>> 0;
                v >>>= 1;
              }
              result = r;
            }
            break;
          default:
            result = ((input & 255) << 8 | input >>> 8 & 255) << 16 >> 16 >>> 0;
            break;
        }
        regs.r[rd] = result;
        return 1;
      }
      if ((hw0 & 65520) === 64176) {
        const input = regs.r[rm] >>> 0;
        let count = 0;
        let v = input;
        if (v === 0) {
          count = 32;
        } else {
          while ((v & 2147483648) === 0) {
            count++;
            v = v << 1 >>> 0;
          }
        }
        regs.r[rd] = count;
        return 1;
      }
      if ((hw0 & 65280) === 64e3) {
        const subop = hw0 >>> 4 & 15;
        if (subop === 0 || subop === 1 || subop === 4 || subop === 5) {
          const rotate = (hw1 >>> 4 & 3) * 8;
          const rmVal = regs.r[rm] >>> 0;
          const rotated = rotate === 0 ? rmVal : (rmVal >>> rotate | rmVal << 32 - rotate) >>> 0;
          let extended;
          switch (subop) {
            case 0:
              extended = rotated << 16 >> 16 >>> 0;
              break;
            case 1:
              extended = rotated & 65535;
              break;
            case 4:
              extended = rotated << 24 >> 24 >>> 0;
              break;
            default:
              extended = rotated & 255;
          }
          regs.r[rd] = rn === 15 ? extended : regs.r[rn] + extended >>> 0;
          return 1;
        }
      }
      return -1;
    }
    function dispatchMultiply(core, hw0, hw1) {
      const regs = core.regs;
      const op = hw0 >>> 4 & 15;
      const op2 = hw1 >>> 4 & 15;
      const rn = hw0 & 15;
      const ra = hw1 >>> 12 & 15;
      const rd = hw1 >>> 8 & 15;
      const rm = hw1 & 15;
      if (op === 1) {
        const nBit = op2 >>> 1 & 1;
        const mBit = op2 & 1;
        const nHalf = nBit ? regs.r[rn] >> 16 : regs.r[rn] << 16 >> 16;
        const mHalf = mBit ? regs.r[rm] >> 16 : regs.r[rm] << 16 >> 16;
        const product = nHalf * mHalf;
        if (ra === 15) {
          regs.r[rd] = product >>> 0;
        } else {
          const acc = regs.r[ra] | 0;
          const sum = acc + product;
          regs.r[rd] = sum >>> 0;
          if (sum > 2147483647 || sum < -2147483648) {
            regs.setQ();
          }
        }
        return 1;
      }
      if (op === 5) {
        const round = hw1 >>> 4 & 1;
        const [hi, lo] = mul64Signed(regs.r[rn], regs.r[rm]);
        let prodHi = hi | 0;
        if (round && lo >>> 0 >= 2147483648)
          prodHi = prodHi + 1 | 0;
        const acc = ra === 15 ? 0 : regs.r[ra] | 0;
        regs.r[rd] = prodHi + acc >>> 0;
        return 1;
      }
      if (op === 0) {
        if ((op2 & 3) === 1) {
          regs.r[rd] = (regs.r[ra] | 0) - Math.imul(regs.r[rn] | 0, regs.r[rm] | 0) >>> 0;
          return 2;
        }
        if (ra === 15) {
          regs.r[rd] = Math.imul(regs.r[rn] | 0, regs.r[rm] | 0) >>> 0;
          return 2;
        }
        regs.r[rd] = Math.imul(regs.r[rn] | 0, regs.r[rm] | 0) + (regs.r[ra] | 0) >>> 0;
        return 2;
      }
      if (op === 11) {
        const divisor = regs.r[rm] >>> 0;
        const dividend = regs.r[rn] >>> 0;
        regs.r[rd] = divisor === 0 ? 0 : dividend / divisor >>> 0;
        return 12;
      }
      if (op === 9) {
        const divisor = regs.r[rm] | 0;
        const dividend = regs.r[rn] | 0;
        if (divisor === 0) {
          regs.r[rd] = 0;
        } else {
          regs.r[rd] = (dividend / divisor | 0) >>> 0;
        }
        return 12;
      }
      const rdLo = ra;
      const rdHi = rd;
      if (op === 8) {
        const [hi, lo] = mul64Signed(regs.r[rn], regs.r[rm]);
        regs.r[rdLo] = lo;
        regs.r[rdHi] = hi;
        return 2;
      }
      if (op === 10) {
        const [hi, lo] = mul64(regs.r[rn] >>> 0, regs.r[rm] >>> 0);
        regs.r[rdLo] = lo;
        regs.r[rdHi] = hi;
        return 2;
      }
      if (op === 12) {
        const acc = (regs.r[rdHi] >>> 0) * 4294967296 + (regs.r[rdLo] >>> 0);
        const [hi, lo] = mul64Signed(regs.r[rn], regs.r[rm]);
        const product = (hi >>> 0) * 4294967296 + (lo >>> 0);
        const signedAcc = acc > 9223372036854776e3 ? acc - 18446744073709552e3 : acc;
        const signedProd = product > 9223372036854776e3 ? product - 18446744073709552e3 : product;
        const sum = signedAcc + signedProd;
        const u64 = sum < 0 ? sum + 18446744073709552e3 : sum;
        regs.r[rdLo] = u64 & 4294967295;
        regs.r[rdHi] = u64 / 4294967296 & 4294967295;
        return 2;
      }
      if (op === 14) {
        const acc = (regs.r[rdHi] >>> 0) * 4294967296 + (regs.r[rdLo] >>> 0);
        const [hi, lo] = mul64(regs.r[rn] >>> 0, regs.r[rm] >>> 0);
        const product = (hi >>> 0) * 4294967296 + (lo >>> 0);
        const sum = acc + product;
        regs.r[rdLo] = sum & 4294967295;
        regs.r[rdHi] = sum / 4294967296 & 4294967295;
        return 2;
      }
      return -1;
    }
    function readSpecialRegister(core, sysm) {
      const regs = core.regs;
      switch (sysm) {
        case 0:
          return regs.xpsr & 4160749568;
        case 1:
          return regs.xpsr & 117440512;
        case 3:
          return (regs.xpsr & 4278190080) >>> 0;
        case 5:
          return regs.ipsr;
        case 8:
          return regs.msp;
        case 9:
          return regs.psp;
        // SP limit registers: SYSm 0x0A / 0x0B (not 0x84/0x85).
        case 10:
          return regs.msplim;
        case 11:
          return regs.psplim;
        case 16:
          return regs.primask & 1;
        case 17:
          return regs.basepri & 255;
        case 18:
          return regs.basepri & 255;
        case 19:
          return regs.faultmask & 1;
        case 20:
          return regs.control & 7;
        // --- Non-Secure banked registers (SYSm bit 7 = NS) ---
        case 136:
          return regs.msp_ns;
        case 137:
          return regs.psp_ns;
        case 138:
          return regs.msplim_ns;
        case 139:
          return regs.psplim_ns;
        case 144:
          return regs.primask_ns & 1;
        case 145:
          return regs.basepri_ns & 255;
        case 147:
          return regs.faultmask_ns & 1;
        case 148:
          return regs.control_ns & 7;
        default:
          core.logger.warn(core.coreLabel, `MRS with unimplemented SYSm: ${sysm}`);
          return 0;
      }
    }
    function writeSpecialRegister(core, sysm, value) {
      const regs = core.regs;
      switch (sysm) {
        case 0:
          regs.xpsr = regs.xpsr & ~4160749568 | value & 4160749568;
          break;
        case 1:
          regs.xpsr = regs.xpsr & ~117440512 | value & 117440512;
          break;
        case 5:
          break;
        case 8:
          regs.msp = value & ~3;
          regs.syncSpFromBanked();
          break;
        case 9:
          regs.psp = value & ~3;
          regs.syncSpFromBanked();
          break;
        case 16:
          regs.primask = value & 1;
          core.interruptsUpdated = true;
          break;
        case 17:
          regs.basepri = value & 255;
          core.interruptsUpdated = true;
          break;
        case 18:
          if ((value & 255) < regs.basepri || regs.basepri === 0) {
            regs.basepri = value & 255;
            core.interruptsUpdated = true;
          }
          break;
        case 19:
          regs.faultmask = value & 1;
          core.interruptsUpdated = true;
          break;
        case 20:
          regs.syncSpToBanked();
          regs.control = value & 3 | regs.control & 4;
          regs.syncSpFromBanked();
          break;
        case 10:
          regs.msplim = value & ~7;
          break;
        case 11:
          regs.psplim = value & ~7;
          break;
        case 136:
          regs.msp_ns = value & ~3;
          break;
        case 137:
          regs.psp_ns = value & ~3;
          break;
        case 138:
          regs.msplim_ns = value & ~7;
          break;
        case 139:
          regs.psplim_ns = value & ~7;
          break;
        case 144:
          regs.primask_ns = value & 1;
          break;
        case 145:
          regs.basepri_ns = value & 255;
          break;
        case 147:
          regs.faultmask_ns = value & 1;
          break;
        case 148: {
          regs.control_ns = value & 3 | regs.control_ns & 4;
          break;
        }
        default:
          core.logger.warn(core.coreLabel, `MSR with unimplemented SYSm: ${sysm}`);
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/cortex-m33/core.js
var require_core = __commonJS({
  "node_modules/rp2350js/dist/cjs/cortex-m33/core.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.CortexM33Core = exports2.Fault = exports2.EXC_EXTERNAL = exports2.EXC_SYSTICK = exports2.EXC_PENDSV = exports2.EXC_DEBUGMON = exports2.EXC_SVCALL = exports2.EXC_SECUREFAULT = exports2.EXC_USAGEFAULT = exports2.EXC_BUSFAULT = exports2.EXC_MEMMANAGE = exports2.EXC_HARDFAULT = exports2.EXC_NMI = exports2.EXC_RESET = void 0;
    var registers_12 = require_registers();
    var conditions_12 = require_conditions();
    var execute_thumb16_1 = require_execute_thumb16();
    var execute_thumb32_1 = require_execute_thumb32();
    exports2.EXC_RESET = 1;
    exports2.EXC_NMI = 2;
    exports2.EXC_HARDFAULT = 3;
    exports2.EXC_MEMMANAGE = 4;
    exports2.EXC_BUSFAULT = 5;
    exports2.EXC_USAGEFAULT = 6;
    exports2.EXC_SECUREFAULT = 7;
    exports2.EXC_SVCALL = 11;
    exports2.EXC_DEBUGMON = 12;
    exports2.EXC_PENDSV = 14;
    exports2.EXC_SYSTICK = 15;
    exports2.EXC_EXTERNAL = 16;
    var CONTROL_FPCA = 1 << 2;
    var FPCCR_LSPEN = 1 << 30;
    var FPCCR_LSPACT = 1 << 0;
    var UFSR_STKOF = 1 << 20;
    var HFSR_FORCED = 1 << 30;
    var SHCSR_MEMFAULTENA = 1 << 16;
    var SHCSR_BUSFAULTENA = 1 << 17;
    var SHCSR_USGFAULTENA = 1 << 18;
    var Fault;
    (function(Fault2) {
      Fault2[Fault2["UsageFault"] = 0] = "UsageFault";
      Fault2[Fault2["MemManage"] = 1] = "MemManage";
      Fault2[Fault2["BusFault"] = 2] = "BusFault";
      Fault2[Fault2["Nmi"] = 3] = "Nmi";
    })(Fault || (exports2.Fault = Fault = {}));
    var ExecutionMode;
    (function(ExecutionMode2) {
      ExecutionMode2[ExecutionMode2["Thread"] = 0] = "Thread";
      ExecutionMode2[ExecutionMode2["Handler"] = 1] = "Handler";
    })(ExecutionMode || (ExecutionMode = {}));
    var CortexM33Core = class {
      constructor(chip, coreLabel, coreIndex) {
        this.chip = chip;
        this.coreLabel = coreLabel;
        this.coreIndex = coreIndex;
        this.regs = new registers_12.M33Registers();
        this.cycles = 0;
        this.waiting = false;
        this.eventRegistered = false;
        this.interruptsUpdated = false;
        this.breakRewind = 0;
        this.currentInstrAddr = 0;
        this.pendingSVCall = false;
        this.pendingFault = null;
        this.currentMode = ExecutionMode.Thread;
        this.secure = true;
        this.blTaken = (_core, _blx) => {
        };
        this.regs.reset();
      }
      get logger() {
        return this.chip.logger;
      }
      get PC() {
        return this.regs.pc;
      }
      set PC(value) {
        this.regs.pc = value;
      }
      /** Fetch the per-core PPB state if the chip is ARM. */
      ppb() {
        const chip = this.chip;
        return chip.ppb.coreState[this.coreIndex];
      }
      // SEV (send-event): wake the sibling core if it's sleeping, otherwise latch
      // a pending event so its next WFE returns immediately.
      fireSEV() {
        if (this.otherCore.waiting) {
          this.otherCore.waiting = false;
        } else {
          this.otherCore.eventRegistered = true;
        }
      }
      /**
       * Reset the core to its post-boot state.
       *
       * @param enableCoprocessors When true, sets CPACR to enable full access to
       * all 8 coprocessor slots (CP0-CP11) directly. See `RP2350.reset()`.
       */
      reset(enableCoprocessors = false) {
        this.regs.reset();
        this.cycles = 0;
        this.waiting = false;
        this.eventRegistered = false;
        this.interruptsUpdated = false;
        this.pendingSVCall = false;
        this.pendingFault = null;
        this.currentMode = ExecutionMode.Thread;
        this.secure = true;
        if (enableCoprocessors) {
          this.ppb().cpacr = 16764675;
        }
        const vtor = this.ppb().vtor >>> 0;
        const initialSp = this.chip.readUint32(vtor) >>> 0;
        this.regs.msp = initialSp;
        this.regs.sp = initialSp;
        this.regs.pc = this.chip.readUint32(vtor + 4) >>> 0 & ~1;
      }
      /**
       * Assert / deassert a hardware interrupt. Routes into the per-core NVIC
       * pending bit array (held on the PPB peripheral so it's reachable from
       * MMIO writes too).
       */
      setInterrupt(irq, value) {
        if (irq < 0 || irq >= 52)
          return;
        const st = this.ppb();
        const bank = irq < 32 ? 0 : 1;
        const bit = irq < 32 ? irq : irq - 32;
        const mask = 1 << bit;
        if (value) {
          if (!(st.nvicPending[bank] & mask)) {
            st.nvicPending[bank] |= mask;
            this.interruptsUpdated = true;
            if (this.waiting && this.checkForInterrupts()) {
              this.waiting = false;
            }
          }
        } else {
          st.nvicPending[bank] &= ~mask;
        }
      }
      /**
       * Find the highest-priority pending exception that beats the current
       * execution priority, and enter its handler. Implements PRIMASK / FAULTMASK
       * / BASEPRI masking + 16-level priority arbitration.
       *
       * Returns true if a handler was entered.
       */
      checkForInterrupts() {
        const regs = this.regs;
        const st = this.ppb();
        let currentPriority = regs.ipsr === 0 ? 256 : this.exceptionPriority(regs.ipsr);
        if (regs.primask)
          currentPriority = Math.min(currentPriority, 0);
        if (regs.faultmask)
          currentPriority = Math.min(currentPriority, -1);
        if (regs.basepri)
          currentPriority = Math.min(currentPriority, regs.basepri & 224);
        if (st.pendingNMI && this.exceptionPriority(exports2.EXC_NMI) < currentPriority) {
          st.pendingNMI = false;
          this.exceptionEntry(exports2.EXC_NMI);
          return true;
        }
        if (this.pendingSVCall && this.exceptionPriority(exports2.EXC_SVCALL) < currentPriority) {
          this.pendingSVCall = false;
          this.exceptionEntry(exports2.EXC_SVCALL);
          return true;
        }
        if (st.pendingPendSV && this.exceptionPriority(exports2.EXC_PENDSV) < currentPriority) {
          st.pendingPendSV = false;
          this.exceptionEntry(exports2.EXC_PENDSV);
          return true;
        }
        if (st.pendingSystick && this.exceptionPriority(exports2.EXC_SYSTICK) < currentPriority) {
          st.pendingSystick = false;
          this.exceptionEntry(exports2.EXC_SYSTICK);
          return true;
        }
        let bestVector = -1;
        let bestPriority = currentPriority;
        for (let irq = 0; irq < 52; irq++) {
          const bank = irq < 32 ? 0 : 1;
          const bit = irq < 32 ? irq : irq - 32;
          if ((st.nvicPending[bank] & 1 << bit) !== 0 && (st.nvicEnabled[bank] & 1 << bit) !== 0) {
            const pri = st.nvicPriority[irq] << 4 & 224;
            if (pri < bestPriority) {
              bestPriority = pri;
              bestVector = exports2.EXC_EXTERNAL + irq;
            }
          }
        }
        if (bestVector >= 0) {
          const irq = bestVector - exports2.EXC_EXTERNAL;
          const bank = irq < 32 ? 0 : 1;
          const bit = irq < 32 ? irq : irq - 32;
          st.nvicPending[bank] &= ~(1 << bit);
          st.nvicActive[bank] |= 1 << bit;
          this.exceptionEntry(bestVector);
          return true;
        }
        this.interruptsUpdated = false;
        return false;
      }
      /** Compute the priority of a given exception vector. */
      exceptionPriority(excNum) {
        const st = this.ppb();
        switch (excNum) {
          case exports2.EXC_RESET:
            return -3;
          case exports2.EXC_NMI:
            return -2;
          case exports2.EXC_HARDFAULT:
            return -1;
          case exports2.EXC_SVCALL:
            return st.shpr2 >>> 24 & 224;
          case exports2.EXC_PENDSV:
            return st.shpr3 >>> 16 & 224;
          case exports2.EXC_SYSTICK:
            return st.shpr3 >>> 24 & 224;
          default:
            if (excNum >= exports2.EXC_EXTERNAL) {
              return st.nvicPriority[excNum - exports2.EXC_EXTERNAL] << 4 & 224;
            }
            return 256;
        }
      }
      /** Exception entry with FP stacking, stack-limit check, lockup detection. */
      exceptionEntry(excNum) {
        const regs = this.regs;
        const st = this.ppb();
        if (excNum === exports2.EXC_HARDFAULT && regs.ipsr === exports2.EXC_HARDFAULT) {
          return;
        }
        regs.syncSpToBanked();
        const usePsp = !regs.inHandlerMode() && regs.activeSpIsPsp();
        const originalSp = usePsp ? regs.psp : regs.msp;
        const alignedSp = originalSp & ~7;
        const wasPadded = alignedSp !== originalSp;
        const hadFp = (regs.control & CONTROL_FPCA) !== 0;
        const fpExtra = hadFp ? 72 : 0;
        const frameSp = alignedSp - 32 - fpExtra >>> 0;
        const limit = usePsp ? regs.psplim : regs.msplim;
        if (limit > 0 && frameSp < limit) {
          st.cfsr |= UFSR_STKOF;
          regs.control &= ~2;
          regs.syncSpFromBanked();
          this.pendingFault = Fault.UsageFault;
          return;
        }
        const itMask = 100727808;
        const itBits = (regs.itState & 192) << 19 | (regs.itState & 63) << 10;
        let stackedXpsr = regs.xpsr & ~itMask | itBits;
        if (wasPadded)
          stackedXpsr |= 1 << 9;
        this.chip.writeUint32(frameSp, regs.r[0]);
        this.chip.writeUint32(frameSp + 4 >>> 0, regs.r[1]);
        this.chip.writeUint32(frameSp + 8 >>> 0, regs.r[2]);
        this.chip.writeUint32(frameSp + 12 >>> 0, regs.r[3]);
        this.chip.writeUint32(frameSp + 16 >>> 0, regs.r[12]);
        this.chip.writeUint32(frameSp + 20 >>> 0, regs.lr);
        const returnAddr = excNum >= exports2.EXC_HARDFAULT && excNum <= exports2.EXC_SECUREFAULT ? this.currentInstrAddr >>> 0 : regs.pc;
        this.chip.writeUint32(frameSp + 24 >>> 0, returnAddr & ~1);
        this.chip.writeUint32(frameSp + 28 >>> 0, stackedXpsr >>> 0);
        if (hadFp) {
          const fpRegionSp = frameSp + 32 >>> 0;
          st.fpcar = fpRegionSp;
          if (st.fpccr & FPCCR_LSPEN) {
            st.fpccr |= FPCCR_LSPACT;
          } else {
            for (let i = 0; i < 16; i++) {
              this.chip.writeUint32(fpRegionSp + i * 4 >>> 0, regs.s[i] >>> 0);
            }
            this.chip.writeUint32(fpRegionSp + 64 >>> 0, regs.fpscr);
            this.chip.writeUint32(fpRegionSp + 68 >>> 0, 0);
          }
        }
        if (usePsp)
          regs.psp = frameSp;
        else
          regs.msp = frameSp;
        let excReturn = hadFp ? 4294967264 : 4294967280;
        if (regs.inHandlerMode())
          excReturn |= 1;
        else if (usePsp)
          excReturn |= 13;
        else
          excReturn |= 9;
        regs.lr = excReturn >>> 0;
        const vector = this.chip.readUint32(st.vtor + excNum * 4 >>> 0) >>> 0;
        regs.pc = (vector & ~1) >>> 0;
        regs.xpsr = (regs.xpsr & ~511 | excNum) >>> 0;
        regs.control &= ~2;
        regs.control &= ~CONTROL_FPCA;
        regs.itState = 0;
        regs.syncSpFromBanked();
        this.currentMode = ExecutionMode.Handler;
        this.eventRegistered = true;
      }
      /** Exception return: pop frame, FP unstacking, integrity check, tail-chain. */
      exceptionReturn(excReturn) {
        const regs = this.regs;
        const st = this.ppb();
        const returnToPsp = (excReturn & 4) !== 0;
        const returnToHandler = (excReturn & 8) === 0;
        const hadFpFrame = (excReturn & 16) === 0;
        const lspact = (st.fpccr & FPCCR_LSPACT) !== 0;
        if (hadFpFrame ? !lspact && st.fpcar === 0 : lspact) {
          st.cfsr |= 1 << 17;
          this.pendingFault = Fault.UsageFault;
          return;
        }
        regs.syncSpToBanked();
        const frameSp = returnToPsp ? regs.psp : regs.msp;
        regs.r[0] = this.chip.readUint32(frameSp) >>> 0;
        regs.r[1] = this.chip.readUint32(frameSp + 4 >>> 0) >>> 0;
        regs.r[2] = this.chip.readUint32(frameSp + 8 >>> 0) >>> 0;
        regs.r[3] = this.chip.readUint32(frameSp + 12 >>> 0) >>> 0;
        regs.r[12] = this.chip.readUint32(frameSp + 16 >>> 0) >>> 0;
        regs.lr = this.chip.readUint32(frameSp + 20 >>> 0) >>> 0;
        const newPc = this.chip.readUint32(frameSp + 24 >>> 0) >>> 0;
        const psr = this.chip.readUint32(frameSp + 28 >>> 0) >>> 0;
        if (hadFpFrame && lspact)
          this.flushLazyFp();
        if (hadFpFrame) {
          const fpRegionSp = frameSp + 32 >>> 0;
          for (let i = 0; i < 16; i++) {
            regs.s[i] = this.chip.readUint32(fpRegionSp + i * 4 >>> 0);
          }
          regs.fpscr = this.chip.readUint32(fpRegionSp + 64 >>> 0) >>> 0;
        }
        const padBit = (psr & 1 << 9) !== 0 ? 4 : 0;
        const frameSize = 32 + (hadFpFrame ? 72 : 0) + padBit;
        const newSp = frameSp + frameSize >>> 0;
        if (returnToPsp)
          regs.psp = newSp;
        else
          regs.msp = newSp;
        const IT_MASK = 100727808;
        regs.xpsr = ((psr | 16777216) & ~(1 << 9) & ~IT_MASK) >>> 0;
        regs.itState = (psr >>> 19 & 192 | psr >>> 10 & 63) & 255;
        regs.pc = (newPc & ~1) >>> 0;
        if (returnToHandler) {
          this.currentMode = ExecutionMode.Handler;
          regs.control &= ~2;
        } else {
          this.currentMode = ExecutionMode.Thread;
          if (returnToPsp)
            regs.control |= 2;
          else
            regs.control &= ~2;
        }
        regs.syncSpFromBanked();
        const wasActiveVector = regs.ipsr;
        if (wasActiveVector >= exports2.EXC_EXTERNAL) {
          const irq = wasActiveVector - exports2.EXC_EXTERNAL;
          const bank = irq < 32 ? 0 : 1;
          const bit = irq < 32 ? irq : irq - 32;
          st.nvicActive[bank] &= ~(1 << bit);
        }
        if (!returnToHandler) {
          regs.xpsr = (regs.xpsr & ~511) >>> 0;
        }
        if (hadFpFrame) {
          regs.control |= CONTROL_FPCA;
        } else {
          regs.control &= ~CONTROL_FPCA;
        }
        this.interruptsUpdated = true;
        this.eventRegistered = true;
      }
      /** Flush lazy FP state to the reserved frame. */
      flushLazyFp() {
        const regs = this.regs;
        const st = this.ppb();
        if (!(st.fpccr & FPCCR_LSPACT))
          return;
        const fpRegionSp = st.fpcar;
        for (let i = 0; i < 16; i++) {
          this.chip.writeUint32(fpRegionSp + i * 4 >>> 0, regs.s[i] >>> 0);
        }
        this.chip.writeUint32(fpRegionSp + 64 >>> 0, regs.fpscr);
        st.fpccr &= ~FPCCR_LSPACT;
        regs.control |= CONTROL_FPCA;
      }
      /** Deliver a synchronous fault, escalating to HardFault if handler disabled. */
      deliverFault(fault) {
        const st = this.ppb();
        let excNum;
        switch (fault) {
          case Fault.UsageFault:
            excNum = st.shcsr & SHCSR_USGFAULTENA ? exports2.EXC_USAGEFAULT : (st.hfsr |= HFSR_FORCED, exports2.EXC_HARDFAULT);
            break;
          case Fault.MemManage:
            excNum = st.shcsr & SHCSR_MEMFAULTENA ? exports2.EXC_MEMMANAGE : (st.hfsr |= HFSR_FORCED, exports2.EXC_HARDFAULT);
            break;
          case Fault.BusFault:
            excNum = st.shcsr & SHCSR_BUSFAULTENA ? exports2.EXC_BUSFAULT : (st.hfsr |= HFSR_FORCED, exports2.EXC_HARDFAULT);
            break;
          case Fault.Nmi:
            excNum = exports2.EXC_NMI;
            break;
        }
        this.exceptionEntry(excNum);
      }
      /**
       * BX/POP-PC write to PC: detect EXC_RETURN magic and trigger exception
       * return when in Handler mode. Per ARMv8-M §B1.5.2, EXC_RETURN bits
       * [31:24]=0xff.
       */
      bxWritePC(address) {
        if (this.regs.inHandlerMode() && address >>> 24 === 255) {
          this.exceptionReturn(address & 268435455);
        } else {
          this.regs.pc = (address & ~1) >>> 0;
        }
      }
      /**
       * Byte-composed unaligned memory access helpers. Only LDR/STR (single
       * register), LDRH/STRH, and TBH may access unaligned addresses in Normal
       * memory (ARMv8-M ARM §B8.3 / RP2350 datasheet) — LDM/STM, LDRD/STRD, and
       * the exclusive/acquire-release family require natural alignment and fault
       * otherwise (`this.chip.readUint32`/`writeUint32`/`readUint16`/
       * `writeUint16` throw on misalignment; callers executing those opcodes
       * must keep calling them directly instead of these helpers).
       */
      readUint32Unaligned(address) {
        address = address >>> 0;
        if ((address & 3) === 0)
          return this.chip.readUint32(address) >>> 0;
        return (this.chip.readUint8(address) | this.chip.readUint8(address + 1 >>> 0) << 8 | this.chip.readUint8(address + 2 >>> 0) << 16 | this.chip.readUint8(address + 3 >>> 0) << 24) >>> 0;
      }
      writeUint32Unaligned(address, value) {
        address = address >>> 0;
        if ((address & 3) === 0) {
          this.chip.writeUint32(address, value);
          return;
        }
        this.chip.writeUint8(address, value & 255);
        this.chip.writeUint8(address + 1 >>> 0, value >>> 8 & 255);
        this.chip.writeUint8(address + 2 >>> 0, value >>> 16 & 255);
        this.chip.writeUint8(address + 3 >>> 0, value >>> 24 & 255);
      }
      readUint16Unaligned(address) {
        address = address >>> 0;
        if ((address & 1) === 0)
          return this.chip.readUint16(address) >>> 0;
        return (this.chip.readUint8(address) | this.chip.readUint8(address + 1 >>> 0) << 8) >>> 0;
      }
      writeUint16Unaligned(address, value) {
        address = address >>> 0;
        if ((address & 1) === 0) {
          this.chip.writeUint16(address, value);
          return;
        }
        this.chip.writeUint8(address, value & 255);
        this.chip.writeUint8(address + 1 >>> 0, value >>> 8 & 255);
      }
      /**
       * Execute one instruction: Thumb-16 / Thumb-32 dispatch, IT-block handling,
       * and exception entry on pending IRQs.
       */
      executeInstruction() {
        if (this.waiting) {
          this.cycles++;
          return 1;
        }
        if (this.interruptsUpdated) {
          if (this.checkForInterrupts()) {
            if (this.pendingFault !== null) {
              const f = this.pendingFault;
              this.pendingFault = null;
              this.deliverFault(f);
            }
            this.cycles += 12;
            return 12;
          }
        }
        const regs = this.regs;
        const opcodePC = regs.pc & ~1;
        this.currentInstrAddr = opcodePC;
        const opcode = this.chip.readUint16(opcodePC);
        const wide = (0, execute_thumb32_1.isThumb32)(opcode);
        const opcode2 = wide ? this.chip.readUint16(opcodePC + 2) : 0;
        const inItBlock = regs.itState !== 0;
        let pass = true;
        if (inItBlock) {
          pass = (0, conditions_12.conditionPassed)(regs, regs.itState >>> 4 & 15);
        }
        regs.pc = opcodePC + 2 >>> 0;
        if (wide) {
          regs.pc = opcodePC + 4 >>> 0;
        }
        let deltaCycles;
        if (pass) {
          if (wide) {
            const result = (0, execute_thumb32_1.executeThumb32)(this, opcodePC, opcode, opcode2);
            deltaCycles = result < 0 ? 1 : result;
            if (result < 0) {
              if (this.pendingFault === null) {
                throw new Error(`Unimplemented Thumb-32 instruction at 0x${opcodePC.toString(16)} (0x${opcode.toString(16)} 0x${opcode2.toString(16)})`);
              }
            }
          } else {
            const result = (0, execute_thumb16_1.executeThumb16)(this, opcodePC, opcode);
            if (result === -1) {
              if (this.pendingFault === null) {
                throw new Error(`Unimplemented Thumb-16 instruction at 0x${opcodePC.toString(16)} (0x${opcode.toString(16)})`);
              }
              deltaCycles = 1;
            } else {
              deltaCycles = result;
            }
          }
        } else {
          deltaCycles = 1;
        }
        if (inItBlock) {
          (0, execute_thumb16_1.advanceItState)(this);
        }
        if (this.pendingFault !== null) {
          const f = this.pendingFault;
          this.pendingFault = null;
          this.deliverFault(f);
          this.cycles += 12;
          return 12 + deltaCycles;
        }
        this.cycles += deltaCycles;
        return deltaCycles;
      }
    };
    exports2.CortexM33Core = CortexM33Core;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/ppb_rp2350.js
var require_ppb_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/ppb_rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPPPB2350 = exports2.SCB_MVFR2 = exports2.SCB_MVFR1 = exports2.SCB_MVFR0 = exports2.SCB_FPDSCR = exports2.SCB_FPCAR = exports2.SCB_FPCCR = exports2.SCB_SFAR = exports2.SCB_SFSR = exports2.SAU_RLAR = exports2.SAU_RBAR = exports2.SAU_RNR = exports2.SAU_TYPE = exports2.SAU_CTRL = exports2.MPU_MAIR1 = exports2.MPU_MAIR0 = exports2.MPU_RLAR = exports2.MPU_RBAR = exports2.MPU_RNR = exports2.MPU_CTRL = exports2.MPU_TYPE = exports2.SCB_NSACR = exports2.SCB_CPACR = exports2.SCB_BFAR = exports2.SCB_MMFAR = exports2.SCB_DFSR = exports2.SCB_HFSR = exports2.SCB_CFSR = exports2.SCB_SHCSR = exports2.SCB_SHPR3 = exports2.SCB_SHPR2 = exports2.SCB_SHPR1 = exports2.SCB_CCR = exports2.SCB_SCR = exports2.SCB_AIRCR = exports2.SCB_VTOR = exports2.SCB_ICSR = exports2.SCB_CPUID = void 0;
    var timer32_1 = require_timer32();
    var peripheral_12 = require_peripheral();
    var NVIC_BASE = 57600;
    var SYSTICK_BASE = 57360;
    exports2.SCB_CPUID = 60672;
    exports2.SCB_ICSR = 60676;
    exports2.SCB_VTOR = 60680;
    exports2.SCB_AIRCR = 60684;
    exports2.SCB_SCR = 60688;
    exports2.SCB_CCR = 60692;
    exports2.SCB_SHPR1 = 60696;
    exports2.SCB_SHPR2 = 60700;
    exports2.SCB_SHPR3 = 60704;
    exports2.SCB_SHCSR = 60708;
    exports2.SCB_CFSR = 60712;
    exports2.SCB_HFSR = 60716;
    exports2.SCB_DFSR = 60720;
    exports2.SCB_MMFAR = 60724;
    exports2.SCB_BFAR = 60728;
    exports2.SCB_CPACR = 60808;
    exports2.SCB_NSACR = 60812;
    exports2.MPU_TYPE = 60816;
    exports2.MPU_CTRL = 60820;
    exports2.MPU_RNR = 60824;
    exports2.MPU_RBAR = 60828;
    exports2.MPU_RLAR = 60832;
    exports2.MPU_MAIR0 = 60864;
    exports2.MPU_MAIR1 = 60868;
    exports2.SAU_CTRL = 60880;
    exports2.SAU_TYPE = 60884;
    exports2.SAU_RNR = 60888;
    exports2.SAU_RBAR = 60892;
    exports2.SAU_RLAR = 60896;
    exports2.SCB_SFSR = 60900;
    exports2.SCB_SFAR = 60904;
    exports2.SCB_FPCCR = 61236;
    exports2.SCB_FPCAR = 61240;
    exports2.SCB_FPDSCR = 61244;
    exports2.SCB_MVFR0 = 61248;
    exports2.SCB_MVFR1 = 61252;
    exports2.SCB_MVFR2 = 61256;
    var SYST_CSR = 16;
    var SYST_RVR = 20;
    var SYST_CVR = 24;
    var SYST_CALIB = 28;
    var NVIC_ISER0 = 0;
    var NVIC_ISER1 = 4;
    var NVIC_ICER0 = 128;
    var NVIC_ICER1 = 132;
    var NVIC_ISPR0 = 256;
    var NVIC_ISPR1 = 260;
    var NVIC_ICPR0 = 384;
    var NVIC_ICPR1 = 388;
    var NVIC_IABR0 = 512;
    var NVIC_IABR1 = 516;
    var NVIC_IPR0 = 1024;
    var NVIC_IPR_LAST = 1087;
    var ICSR_NMIPENDSET = 1 << 31;
    var ICSR_PENDSVSET = 1 << 28;
    var ICSR_PENDSVCLR = 1 << 27;
    var ICSR_PENDSTSET = 1 << 26;
    var ICSR_PENDSTCLR = 1 << 25;
    var ICSR_ISRPREEMPT = 1 << 23;
    var ICSR_ISRPENDING = 1 << 22;
    var ICSR_VECTPENDING_SHIFT = 12;
    var ICSR_VECTPENDING_MASK = 511;
    var ICSR_VECTACTIVE_SHIFT = 0;
    var ICSR_VECTACTIVE_MASK = 511;
    var M33_CPUID = 1091555859;
    var NUM_EXTERNAL_IRQS = 52;
    var NUM_PRIORITY_LEVELS = 16;
    var PRIORITY_MASK = NUM_PRIORITY_LEVELS - 1;
    var RPPPB2350 = class extends peripheral_12.BasePeripheral {
      constructor(rp2350, name) {
        super(rp2350, name);
        this.coreState = [this.makeCoreState(0), this.makeCoreState(1)];
      }
      makeCoreState(coreIndex) {
        const systickTimer = new timer32_1.Timer32("M33_SysTick", this.rp2040.clock, this.rp2040.clkSys);
        systickTimer.top = 16777215;
        systickTimer.mode = timer32_1.TimerMode.Decrement;
        systickTimer.enable = false;
        const systickAlarm = new timer32_1.Timer32PeriodicAlarm("M33_SysTick_Alarm", systickTimer, () => {
          const st = this.coreState[coreIndex];
          st.systickCountFlag = true;
          if (st.systickIntEnable) {
            st.pendingSystick = true;
            const core = this.rp2040.core[coreIndex];
            core.interruptsUpdated = true;
          }
          systickTimer.set(st.systickReload);
        });
        systickAlarm.target = 0;
        systickAlarm.enable = true;
        return {
          nvicPending: [0, 0],
          nvicEnabled: [0, 0],
          nvicActive: [0, 0],
          nvicPriority: new Uint8Array(NUM_EXTERNAL_IRQS),
          pendingNMI: false,
          pendingPendSV: false,
          pendingSystick: false,
          vtor: 0,
          aircr: 0,
          scr: 0,
          ccr: 0,
          shcsr: 0,
          cfsr: 0,
          hfsr: 0,
          cpacr: 0,
          shpr2: 0,
          shpr3: 0,
          fpccr: 0,
          fpcar: 0,
          fpdscr: 0,
          dcpHalves: new Uint32Array(16),
          dcpStatus: 0,
          rcpSalt: 0,
          rcpSaltValid: false,
          rcpCount: 0,
          mpuCtrl: 0,
          mpuRnr: 0,
          mpuRegions: Array.from({ length: 8 }, () => ({ rbar: 0, rlar: 0 })),
          mpuMair: [0, 0],
          sauCtrl: 0,
          sauRnr: 0,
          sauRegions: Array.from({ length: 8 }, () => ({ rbar: 0, rlar: 0 })),
          sfsr: 0,
          sfar: 0,
          systickCountFlag: false,
          systickClkSource: false,
          systickIntEnable: false,
          systickReload: 0,
          systickTimer,
          systickAlarm
        };
      }
      readUint32ViaCore(offset, core) {
        const st = this.coreState[core];
        if (offset === exports2.SCB_CPUID)
          return M33_CPUID;
        if (offset === exports2.SCB_ICSR) {
          const hasPending = st.nvicPending[0] !== 0 || st.nvicPending[1] !== 0 || st.pendingPendSV || st.pendingSystick;
          let vectPending = 0;
          if (st.pendingNMI) {
            vectPending = 2;
          } else if (hasPending) {
            vectPending = this.lowestPendingVector(st);
          }
          const coreRegs = this.coreRegs(core);
          const vectActive = coreRegs.ipsr;
          return (st.pendingNMI ? ICSR_NMIPENDSET : 0) | (st.pendingPendSV ? ICSR_PENDSVSET : 0) | (st.pendingSystick ? ICSR_PENDSTSET : 0) | (hasPending || st.pendingNMI ? ICSR_ISRPENDING : 0) | (vectPending & ICSR_VECTPENDING_MASK) << ICSR_VECTPENDING_SHIFT | (vectActive & ICSR_VECTACTIVE_MASK) << ICSR_VECTACTIVE_SHIFT;
        }
        if (offset === exports2.SCB_VTOR)
          return st.vtor;
        if (offset === exports2.SCB_AIRCR)
          return st.aircr;
        if (offset === exports2.SCB_SCR)
          return st.scr;
        if (offset === exports2.SCB_CCR)
          return st.ccr;
        if (offset === exports2.SCB_SHCSR)
          return st.shcsr;
        if (offset === exports2.SCB_CFSR)
          return st.cfsr;
        if (offset === exports2.SCB_HFSR)
          return st.hfsr;
        if (offset === exports2.SCB_CPACR)
          return st.cpacr;
        if (offset === exports2.SCB_SHPR2)
          return st.shpr2;
        if (offset === exports2.SCB_SHPR3)
          return st.shpr3;
        if (offset === exports2.SCB_FPCCR)
          return st.fpccr;
        if (offset === exports2.SCB_FPCAR)
          return st.fpcar;
        if (offset === exports2.SCB_FPDSCR)
          return st.fpdscr;
        if (offset === exports2.SCB_MVFR0)
          return 269549601;
        if (offset === exports2.SCB_MVFR1)
          return 0;
        if (offset === exports2.SCB_MVFR2)
          return 64;
        if (offset === exports2.MPU_TYPE)
          return 2048;
        if (offset === exports2.MPU_CTRL)
          return st.mpuCtrl;
        if (offset === exports2.MPU_RNR)
          return st.mpuRnr;
        if (offset === exports2.MPU_RBAR || offset === exports2.MPU_RLAR) {
          const r = st.mpuRegions[st.mpuRnr & 7];
          return offset === exports2.MPU_RBAR ? r.rbar : r.rlar;
        }
        if (offset === exports2.MPU_MAIR0)
          return st.mpuMair[0];
        if (offset === exports2.MPU_MAIR1)
          return st.mpuMair[1];
        if (offset === exports2.SAU_CTRL)
          return st.sauCtrl;
        if (offset === exports2.SAU_TYPE)
          return 8;
        if (offset === exports2.SAU_RNR)
          return st.sauRnr;
        if (offset === exports2.SAU_RBAR || offset === exports2.SAU_RLAR) {
          const r = st.sauRegions[st.sauRnr & 7];
          return offset === exports2.SAU_RBAR ? r.rbar : r.rlar;
        }
        if (offset === exports2.SCB_SFSR)
          return st.sfsr;
        if (offset === exports2.SCB_SFAR)
          return st.sfar;
        if (offset === NVIC_BASE + NVIC_ISER0 || offset === NVIC_BASE + NVIC_ICER0)
          return st.nvicEnabled[0] >>> 0;
        if (offset === NVIC_BASE + NVIC_ISER1 || offset === NVIC_BASE + NVIC_ICER1)
          return st.nvicEnabled[1] >>> 0;
        if (offset === NVIC_BASE + NVIC_ISPR0 || offset === NVIC_BASE + NVIC_ICPR0)
          return st.nvicPending[0] >>> 0;
        if (offset === NVIC_BASE + NVIC_ISPR1 || offset === NVIC_BASE + NVIC_ICPR1)
          return st.nvicPending[1] >>> 0;
        if (offset === NVIC_BASE + NVIC_IABR0)
          return st.nvicActive[0] >>> 0;
        if (offset === NVIC_BASE + NVIC_IABR1)
          return st.nvicActive[1] >>> 0;
        if (offset >= NVIC_BASE + NVIC_IPR0 && offset <= NVIC_BASE + NVIC_IPR_LAST && (offset & 3) === 0) {
          const regIndex = offset - (NVIC_BASE + NVIC_IPR0) >>> 2;
          let result = 0;
          for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
            const irq = regIndex * 4 + byteIndex;
            if (irq < NUM_EXTERNAL_IRQS) {
              result |= (st.nvicPriority[irq] & PRIORITY_MASK) << 8 * byteIndex + 4;
            }
          }
          return result;
        }
        if (offset === SYSTICK_BASE + SYST_CSR) {
          const countFlagValue = st.systickCountFlag ? 1 << 16 : 0;
          const clkSourceValue = st.systickClkSource ? 1 << 2 : 0;
          const tickIntValue = st.systickIntEnable ? 1 << 1 : 0;
          const enableFlagValue = st.systickTimer.enable ? 1 << 0 : 0;
          st.systickCountFlag = false;
          return countFlagValue | clkSourceValue | tickIntValue | enableFlagValue;
        }
        if (offset === SYSTICK_BASE + SYST_CVR)
          return st.systickTimer.counter;
        if (offset === SYSTICK_BASE + SYST_RVR)
          return st.systickReload;
        if (offset === SYSTICK_BASE + SYST_CALIB)
          return 9999;
        return super.readUint32ViaCore(offset, core);
      }
      writeUint32ViaCore(offset, value, core) {
        const st = this.coreState[core];
        if (offset === exports2.SCB_ICSR) {
          if (value & ICSR_NMIPENDSET) {
            st.pendingNMI = true;
            this.rp2040.core[core].interruptsUpdated = true;
          }
          if (value & ICSR_PENDSVSET) {
            st.pendingPendSV = true;
            this.rp2040.core[core].interruptsUpdated = true;
          }
          if (value & ICSR_PENDSVCLR)
            st.pendingPendSV = false;
          if (value & ICSR_PENDSTSET) {
            st.pendingSystick = true;
            this.rp2040.core[core].interruptsUpdated = true;
          }
          if (value & ICSR_PENDSTCLR)
            st.pendingSystick = false;
          return;
        }
        if (offset === exports2.SCB_VTOR) {
          st.vtor = value & 4294967040;
          return;
        }
        if (offset === exports2.SCB_AIRCR) {
          if (value >>> 16 !== 1530)
            return;
          st.aircr = value;
          return;
        }
        if (offset === exports2.SCB_SCR) {
          st.scr = value;
          return;
        }
        if (offset === exports2.SCB_CCR) {
          st.ccr = value;
          return;
        }
        if (offset === exports2.SCB_SHCSR) {
          st.shcsr = value;
          return;
        }
        if (offset === exports2.SCB_CFSR) {
          st.cfsr &= ~value;
          return;
        }
        if (offset === exports2.SCB_HFSR) {
          st.hfsr &= ~value;
          return;
        }
        if (offset === exports2.SCB_CPACR) {
          st.cpacr = value;
          return;
        }
        if (offset === exports2.SCB_SHPR2) {
          st.shpr2 = value;
          return;
        }
        if (offset === exports2.SCB_SHPR3) {
          st.shpr3 = value;
          return;
        }
        if (offset === exports2.SCB_FPCCR) {
          st.fpccr = value;
          return;
        }
        if (offset === exports2.SCB_FPCAR) {
          st.fpcar = value & ~3;
          return;
        }
        if (offset === exports2.SCB_FPDSCR) {
          st.fpdscr = value;
          return;
        }
        if (offset === exports2.MPU_CTRL) {
          st.mpuCtrl = value & 7;
          return;
        }
        if (offset === exports2.MPU_RNR) {
          st.mpuRnr = value & 7;
          return;
        }
        if (offset === exports2.MPU_RBAR) {
          st.mpuRegions[st.mpuRnr & 7].rbar = value;
          return;
        }
        if (offset === exports2.MPU_RLAR) {
          st.mpuRegions[st.mpuRnr & 7].rlar = value;
          return;
        }
        if (offset === exports2.MPU_MAIR0) {
          st.mpuMair[0] = value;
          return;
        }
        if (offset === exports2.MPU_MAIR1) {
          st.mpuMair[1] = value;
          return;
        }
        if (offset === exports2.SAU_CTRL) {
          st.sauCtrl = value & 3;
          return;
        }
        if (offset === exports2.SAU_RNR) {
          st.sauRnr = value & 7;
          return;
        }
        if (offset === exports2.SAU_RBAR) {
          st.sauRegions[st.sauRnr & 7].rbar = value;
          return;
        }
        if (offset === exports2.SAU_RLAR) {
          st.sauRegions[st.sauRnr & 7].rlar = value;
          return;
        }
        if (offset === exports2.SCB_SFSR) {
          st.sfsr &= ~value;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ISER0) {
          st.nvicEnabled[0] |= value;
          this.rp2040.core[core].interruptsUpdated = true;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ISER1) {
          st.nvicEnabled[1] |= value & ((1 << NUM_EXTERNAL_IRQS - 32) - 1 || 4294967295);
          this.rp2040.core[core].interruptsUpdated = true;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ICER0) {
          st.nvicEnabled[0] &= ~value;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ICER1) {
          st.nvicEnabled[1] &= ~value;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ISPR0) {
          st.nvicPending[0] |= value;
          this.rp2040.core[core].interruptsUpdated = true;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ISPR1) {
          st.nvicPending[1] |= value;
          this.rp2040.core[core].interruptsUpdated = true;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ICPR0) {
          st.nvicPending[0] &= ~value;
          return;
        }
        if (offset === NVIC_BASE + NVIC_ICPR1) {
          st.nvicPending[1] &= ~value;
          return;
        }
        if (offset >= NVIC_BASE + NVIC_IPR0 && offset <= NVIC_BASE + NVIC_IPR_LAST && (offset & 3) === 0) {
          const regIndex = offset - (NVIC_BASE + NVIC_IPR0) >>> 2;
          for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
            const irq = regIndex * 4 + byteIndex;
            if (irq < NUM_EXTERNAL_IRQS) {
              const newPriority = value >>> 8 * byteIndex + 4 & PRIORITY_MASK;
              st.nvicPriority[irq] = newPriority;
            }
          }
          this.rp2040.core[core].interruptsUpdated = true;
          return;
        }
        if (offset === SYSTICK_BASE + SYST_CSR) {
          st.systickClkSource = (value & 1 << 2) !== 0;
          st.systickIntEnable = (value & 1 << 1) !== 0;
          st.systickTimer.enable = (value & 1) !== 0;
          return;
        }
        if (offset === SYSTICK_BASE + SYST_CVR) {
          st.systickTimer.set(0);
          st.systickCountFlag = false;
          return;
        }
        if (offset === SYSTICK_BASE + SYST_RVR) {
          st.systickReload = value;
          return;
        }
        super.writeUint32ViaCore(offset, value, core);
      }
      /** Helper to fetch the M33Registers for a given core index. */
      coreRegs(core) {
        const coreObj = this.rp2040.core[core];
        return coreObj.regs;
      }
      /**
       * Find the lowest-numbered pending external or system exception vector.
       * Used by ICSR reads. Caller must have already confirmed *some* exception
       * is pending. Returns the vector number (16+ for external IRQs, lower for
       * PendSV=14 / SysTick=15).
       */
      lowestPendingVector(st) {
        if (st.pendingPendSV)
          return 14;
        if (st.pendingSystick)
          return 15;
        for (let bank = 0; bank < 2; bank++) {
          const pending = st.nvicPending[bank];
          if (pending) {
            for (let bit = 0; bit < 32; bit++) {
              if (pending & 1 << bit) {
                return 16 + bank * 32 + bit;
              }
            }
          }
        }
        return 0;
      }
    };
    exports2.RPPPB2350 = RPPPB2350;
  }
});

// node_modules/rp2350js/dist/cjs/bootroms/bootrom-rp2040-b1.js
var require_bootrom_rp2040_b1 = __commonJS({
  "node_modules/rp2350js/dist/cjs/bootroms/bootrom-rp2040-b1.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.bootromB1 = void 0;
    exports2.bootromB1 = new Uint32Array([
      537140992,
      239,
      53,
      49,
      33649997,
      13107322,
      29,
      2281841408,
      3489874586,
      805603395,
      3522642577,
      1198529560,
      3892166448,
      4026550004,
      1218377733,
      1610686720,
      1189568577,
      553666716,
      1610695625,
      1198547009,
      10789265,
      7689,
      539575080,
      808595506,
      1935757856,
      1919246960,
      1344305522,
      1918115945,
      1852400737,
      1951146087,
      860880996,
      861012697,
      860619517,
      861143847,
      1397556063,
      877864669,
      1129129681,
      876815937,
      1112876585,
      1413752245,
      1162084741,
      1448542603,
      1179189559,
      1480926369,
      1163011061,
      1347560317,
      1128670149,
      1480794977,
      1128604465,
      69,
      5263943,
      5788227,
      27805267,
      36193363,
      27679302,
      660099910,
      776750406,
      777278276,
      1034700100,
      1215496192,
      687892481,
      4160737567,
      1232207773,
      1745505137,
      3489743386,
      3885195275,
      1315983215,
      1118883599,
      1079628039,
      3506706496,
      1614298896,
      2282288002,
      4026681240,
      3206609377,
      143224097,
      1700844539,
      477019968,
      1281443632,
      553930597,
      1839292729,
      139029793,
      2769015547,
      4160692224,
      671219693,
      4160737782,
      1622736873,
      4293326847,
      2282288e3,
      4293064703,
      4160726273,
      1187053535,
      1631133952,
      3881650048,
      1830862624,
      3556444224,
      671116704,
      1198575838,
      1127687681,
      3187689400,
      940697594,
      3170925248,
      1078113536,
      4026542592,
      3539400706,
      1181763214,
      2115328,
      11113,
      11109,
      11313,
      11517,
      10279,
      10279,
      11697,
      10317,
      10319,
      10369,
      10371,
      10455,
      10457,
      10471,
      10473,
      10687,
      10613,
      10717,
      49,
      10725,
      10831,
      10251,
      10867,
      10415,
      10417,
      10397,
      10399,
      13697,
      13699,
      13707,
      13709,
      13885,
      11873,
      11861,
      12221,
      12569,
      13419,
      13419,
      13021,
      13669,
      13671,
      13683,
      13685,
      14019,
      14021,
      14011,
      14013,
      14385,
      14401,
      14353,
      49,
      15173,
      15329,
      13423,
      14641,
      14033,
      14035,
      14027,
      14029,
      13761,
      13763,
      13787,
      13789,
      13923,
      4085270538,
      4026632200,
      65307,
      1073758208,
      1073774752,
      3489660928,
      1074151432,
      16777216,
      1074102300,
      2953298131,
      3758157056,
      1343228080,
      138561843,
      142819338,
      1074282507,
      415242368,
      406849729,
      1074284847,
      406849921,
      1128810798,
      1198526080,
      139545133,
      4407377,
      1074282507,
      1125648448,
      1074987139,
      142622736,
      1244152579,
      1074790680,
      152780819,
      3120579352,
      2737129328,
      3507227649,
      3506702977,
      3506768129,
      807033880,
      1549289328,
      1198534672,
      806771800,
      176703344,
      151572740,
      1549324548,
      1198534666,
      1198545944,
      805723160,
      2737260400,
      3490644993,
      3489989e3,
      3490120065,
      823136009,
      1198546008,
      1549274761,
      1198534666,
      1545080448,
      1198534660,
      3490054529,
      3490185608,
      806358784,
      806378520,
      243287920,
      807033880,
      243877744,
      806640728,
      18288,
      1227133513,
      3340530119,
      67125252,
      3435973836,
      4042322160,
      67372294,
      50529027,
      33686018,
      33686018,
      16843009,
      16843009,
      16843009,
      16843009,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      65542,
      65538,
      65539,
      65538,
      65540,
      65538,
      65539,
      65538,
      65541,
      65538,
      65539,
      65538,
      65540,
      65538,
      65539,
      65538,
      551616561,
      474554729,
      499981225,
      3187679997,
      1754483202,
      1620261696,
      1187006320,
      1343228540,
      2106804738,
      1241675027,
      1198546963,
      1343228396,
      1343291392,
      1610687232,
      1614962947,
      1623423051,
      1198547075,
      1753434372,
      1947869697,
      2015062043,
      1125341899,
      18200,
      1084,
      3044042755,
      3489799705,
      588216473,
      603996185,
      1242703104,
      412745931,
      1616207892,
      1309671428,
      2335323176,
      2015724162,
      754984e3,
      421842944,
      2201229588,
      3490588928,
      754983252,
      824233984,
      807994953,
      2013337682,
      404441094,
      3489868032,
      570449946,
      3178258522,
      3892011033,
      1343225984,
      1343228396,
      1343225856,
      474330416,
      2011804361,
      1881814312,
      230083,
      2015669251,
      1880896296,
      4793089,
      411648090,
      2010717379,
      3187719472,
      3052404755,
      786438,
      2961506325,
      1610691336,
      2015597315,
      2019760356,
      3522833157,
      2032236899,
      1124794907,
      553723663,
      2432727202,
      3751959,
      164784168,
      4291885055,
      1241894152,
      1612447935,
      2600685755,
      3521397419,
      2953117744,
      1187036656,
      1343228424,
      2145066051,
      2013409321,
      14371075,
      704649304,
      1241698305,
      1198528664,
      1343225988,
      1343225984,
      439664,
      294787,
      721434136,
      2328088863,
      227139,
      2014917417,
      687873347,
      495177984,
      2325970909,
      508559402,
      1208631682,
      404423058,
      1638078619,
      1117332224,
      2150662,
      4291885055,
      423952493,
      3000731691,
      587298595,
      3176355,
      1187036528,
      1343225856,
      3044024832,
      2010783171,
      275201,
      1116766168,
      595644719,
      1125712091,
      858325027,
      721451035,
      595644418,
      1125712411,
      2144541858,
      1910273,
      1099243112,
      2010333299,
      57475104,
      4160701197,
      493092771,
      2997714906,
      411058354,
      2147820032,
      2007112993,
      973176778,
      1755412426,
      1753887784,
      1619671553,
      704673826,
      2145046530,
      2011054166,
      547405168,
      1124139328,
      3889002458,
      308592,
      721447075,
      1755041813,
      3490851584,
      2146770214,
      3490589952,
      2145066467,
      3507104512,
      858325027,
      721451035,
      2150406,
      4277204991,
      1118535667,
      3178287590,
      2330001440,
      4288870399,
      3044075488,
      262157,
      2621457,
      4160684058,
      587267799,
      855728355,
      2121893,
      4160713899,
      3178299343,
      242960,
      1224952322,
      4160702467,
      3172007912,
      16217,
      1343228452,
      1343229376,
      1753442369,
      1116452112,
      587255811,
      4160710666,
      3172007896,
      3037724675,
      2145071923,
      721432620,
      4160737537,
      3172007917,
      3044016131,
      2015048489,
      851972,
      721420310,
      4160737283,
      587267895,
      3371267,
      2097193,
      4160702977,
      3178299322,
      16217,
      570471696,
      1208174850,
      4293195775,
      1187036432,
      1343228356,
      1343229800,
      570471696,
      1208174850,
      4292409343,
      1187036432,
      1343228376,
      1343229844,
      1258534160,
      1225017859,
      4160702468,
      3172007832,
      1885,
      16217,
      1343228356,
      1343229800,
      499365136,
      1753317338,
      3506776576,
      721447115,
      2081149194,
      3506907904,
      587211777,
      1619227852,
      3489809050,
      1619747019,
      1749794064,
      3489737472,
      3891873688,
      721447107,
      1619251446,
      1956405442,
      4283234303,
      3187730416,
      499561840,
      294899,
      721420301,
      474206490,
      721453019,
      250119,
      2015048489,
      1095975514,
      855722506,
      2123411,
      4273666047,
      1744970624,
      1125318939,
      2012569603,
      721447203,
      2150401,
      3178252184,
      3539747467,
      3891951601,
      1343299584,
      671135088,
      1259917326,
      1489240192,
      2144017697,
      2009805569,
      755001509,
      553832713,
      4160684064,
      3178299335,
      687885329,
      1276236272,
      2083252206,
      3489803008,
      1953178369,
      497281011,
      857962458,
      721451035,
      1756090370,
      3489803008,
      4160684064,
      2095840769,
      3521391360,
      2124011,
      1626028801,
      4286773247,
      1187047389,
      1343228424,
      1343229800,
      1343229844,
      3044025088,
      288901,
      4160713771,
      2095841139,
      3508218624,
      908656678,
      721451059,
      2150403,
      4160716577,
      587267735,
      2087352227,
      3490595482,
      488797291,
      989954003,
      570521555,
      2145066403,
      2016490497,
      1079672800,
      4288739327,
      2145648,
      4273928191,
      3187730426,
      308728,
      4265539583,
      1744961573,
      891833113,
      3491578394,
      721451051,
      488886275,
      721518555,
      587321604,
      2144410786,
      2010333259,
      2145000675,
      1083384577,
      1242646800,
      1309820945,
      1712023123,
      1111191159,
      939643138,
      3507562496,
      1716741651,
      4160684064,
      2016149015,
      509157888,
      488718731,
      1610756865,
      587298763,
      872973474,
      3187177443,
      3890570763,
      67109888,
      1343299584,
      1343303680,
      1e5,
      1343291392,
      1292416368,
      4160684072,
      1275592631,
      4160684064,
      2686899,
      4160692481,
      553778977,
      4160684064,
      3178299165,
      1343229800,
      1343229844,
      620803440,
      942213,
      4160684036,
      1118764959,
      480432129,
      2007332821,
      2144411106,
      3489999104,
      1763932117,
      3489737472,
      1201143840,
      2103134983,
      3490261760,
      687892577,
      1755566086,
      3506645760,
      1745485856,
      4267702271,
      1187036528,
      1343228396,
      1260303632,
      1612467230,
      1260266624,
      1612449252,
      82060512,
      1260150812,
      3492554752,
      1126179841,
      1641827354,
      1113876956,
      1646018628,
      1654153817,
      8987130,
      1616528202,
      1745963541,
      1108419074,
      1226101003,
      1745438740,
      553861194,
      1225998346,
      570712074,
      1108437889,
      571265276,
      1259365082,
      855585525,
      578838554,
      97667854,
      570515482,
      1880771341,
      1641594128,
      1187047386,
      1073807368,
      131068,
      1074114560,
      1074102272,
      2953298131,
      1074184192,
      1073774640,
      1073774592,
      1073778736,
      1074110508,
      1074110464,
      1343229620,
      308592,
      536877125,
      3523297964,
      3489671168,
      1258601840,
      1746599968,
      1201170651,
      22750080,
      3891337444,
      1343229372,
      101851872,
      579082369,
      47316995,
      1116807169,
      585881863,
      412812818,
      536879744,
      1117389266,
      1198539072,
      495301936,
      3001159436,
      859242515,
      3623889929,
      1879259911,
      17379329,
      3522380456,
      3187719472,
      3037733376,
      1208371973,
      2048619098,
      3623889791,
      1241860100,
      4160702725,
      3172007413,
      1343228600,
      1343229528,
      1343229476,
      2909,
      1343228080,
      1778535172,
      3037752539,
      3506520730,
      4292933631,
      1187036432,
      1343228616,
      1208268048,
      2145066435,
      3506514688,
      4257413119,
      1187036432,
      1343229528,
      1208221699,
      3624086275,
      989940227,
      1486356635,
      1187006320,
      15799,
      16104,
      33573634,
      1746624536,
      1187006320,
      1073840140,
      308592,
      860162,
      4294113279,
      587473600,
      1126762017,
      235406674,
      1712339713,
      721420809,
      3178287609,
      1241795331,
      90136,
      1134127251,
      1198576123,
      1073803264,
      1073790976,
      808039927,
      1283094531,
      3490327296,
      1617109761,
      2232480751,
      2143858,
      1201170595,
      2282812293,
      1265942007,
      2015043591,
      3507038976,
      2145262947,
      2992340955,
      3659868928,
      132868325,
      537253122,
      3890569312,
      4160684072,
      671154005,
      537186561,
      602662902,
      102442880,
      33495275,
      3656794811,
      807141416,
      4282841087,
      3505399808,
      418073442,
      3656139451,
      2630172,
      4026616160,
      1264647411,
      1612343522,
      3574466291,
      2144935331,
      508755978,
      1264337306,
      858370770,
      688025626,
      570544387,
      856116057,
      133396442,
      108254232,
      587912221,
      3490464286,
      2145000931,
      856162339,
      1263763417,
      3489868032,
      537294873,
      3518579345,
      129200154,
      588043280,
      3508879902,
      3887144960,
      1746619208,
      1201170587,
      3504351232,
      587327402,
      1125345506,
      3889973144,
      84109600,
      1768018337,
      3516794123,
      578823664,
      423822893,
      1116931410,
      407099551,
      1116936539,
      1262147739,
      1763403803,
      671106968,
      3884830935,
      2648293,
      4276418559,
      3489998848,
      417884643,
      4276025343,
      3508411911,
      3557426995,
      26354304,
      3523625621,
      418081251,
      3540009619,
      654436221,
      569434129,
      101261952,
      89266283,
      3640672915,
      1776543603,
      408623339,
      3640672915,
      3002066797,
      3489672960,
      120842081,
      1260442904,
      1184655777,
      788555803,
      1776472099,
      1118541057,
      2466371840,
      413676316,
      3523232387,
      2600534040,
      3523363459,
      1259685472,
      2646019,
      4233818113,
      3574007667,
      1772120291,
      3490721536,
      1776418841,
      4233162753,
      3582396083,
      1746619149,
      1201170523,
      2680630,
      1201170779,
      3504941056,
      1242097456,
      1746010113,
      1771175960,
      671106960,
      3878146282,
      1343229324,
      1343229620,
      3942645788,
      16076,
      1343229372,
      1343229888,
      1343228540,
      1343228444,
      1783019e3,
      3342340,
      2015048489,
      721420336,
      4160737315,
      1768160205,
      2058722,
      1772093445,
      926948945,
      1075388992,
      3640672903,
      1898584770,
      1747479075,
      4026603609,
      2032925709,
      2124130,
      1633884371,
      1746627235,
      1258702744,
      1746534448,
      1612335877,
      4247713791,
      4160732664,
      392105,
      1187047403,
      1343229796,
      3489660952,
      1275901296,
      1826777603,
      1116930053,
      1749274897,
      1618169353,
      3489999616,
      1784684802,
      4239587327,
      1920148224,
      1805806059,
      416481312,
      4160709539,
      3178299313,
      1343228616,
      1343228600,
      308592,
      1292510721,
      1258976616,
      1490026674,
      3489802240,
      4160692481,
      906100095,
      3522440709,
      1099177568,
      2648171,
      1201189601,
      1187036528,
      1343228396,
      1343228424,
      536917264,
      4292933631,
      1241850624,
      1241871635,
      570515475,
      1112689412,
      1696228762,
      1187036432,
      1343228396,
      1343291392,
      1343303680,
      1259217440,
      1612363024,
      1746422541,
      102441936,
      1649959256,
      4196923391,
      1258955328,
      10164419,
      1124755481,
      1612325248,
      1133144090,
      1258709018,
      587536576,
      1615003840,
      1187036432,
      1073803264,
      1343229796,
      268464129,
      134227968,
      701712,
      4026605824,
      3172006855,
      3044035345,
      1276213274,
      3506907648,
      1225869840,
      1611752226,
      1629637136,
      1880760833,
      556289295,
      4160684072,
      594608103,
      996569963,
      620786987,
      2706187,
      1629290528,
      4245747711,
      2687008,
      4160696364,
      3178298635,
      1343229472,
      1343229376,
      1343228472,
      15834,
      5197,
      1343228540,
      1343229244,
      2013995616,
      1075492112,
      706749440,
      2992361748,
      1118009418,
      721345042,
      2286670094,
      3507176099,
      1118013643,
      1209257992,
      4208916479,
      1880909827,
      1896100865,
      4223989759,
      3171942432,
      3522898687,
      721455179,
      2294993400,
      704643100,
      1259000308,
      2144411098,
      3506514179,
      2010200321,
      2014982994,
      3506514435,
      1880766977,
      4288215039,
      4160693249,
      3890346895,
      1343229800,
      1343229376,
      898551,
      1057152,
      1310857,
      4286773247,
      3508546816,
      818085920,
      1229922827,
      4026609919,
      603978487,
      5972565,
      1263293666,
      1424103570,
      2031766347,
      3506711040,
      1787972170,
      570515482,
      2126106,
      817457179,
      822055681,
      2835423748,
      4208914433,
      755097635,
      1262604561,
      704674074,
      1245761795,
      1897753234,
      1746624538,
      2105920,
      2466335037,
      4207734785,
      807862304,
      578938854,
      5381803,
      3524018835,
      3640667008,
      721435521,
      990433541,
      856129571,
      2158198883,
      536903907,
      527154686,
      723467263,
      721475641,
      1227805175,
      824910347,
      4026597408,
      589888171,
      2323171,
      2105956,
      1294618153,
      1880765229,
      978929961,
      2250606054,
      2267383526,
      4026609696,
      2357913,
      858464545,
      587362329,
      871335779,
      2581475,
      576978979,
      926954318,
      1226797946,
      2153611294,
      2170388766,
      3684953,
      4202885121,
      555810851,
      861544963,
      2149217017,
      1709384510,
      1025894335,
      124468735,
      149803451,
      2281744,
      1209213343,
      4199542785,
      1293025312,
      2695692,
      4026609762,
      2161255,
      2695692,
      3884003522,
      3517328641,
      2105918,
      3883616523,
      15864,
      511,
      1343229364,
      1074085888,
      15980,
      4294935193,
      14629,
      15788,
      15800,
      16378,
      1343229621,
      16116,
      1267054064,
      1746010134,
      2416160901,
      3489809050,
      2953125888,
      1266793968,
      1117415538,
      587125240,
      1266614354,
      1117411506,
      1756615154,
      3589211290,
      1777420924,
      3521856145,
      1909249,
      1108557845,
      595644902,
      5990706,
      3521200794,
      3696887,
      4234344447,
      3489933312,
      822018104,
      4233951231,
      1773338629,
      721439856,
      586207241,
      414844434,
      755012097,
      1167622,
      1116818028,
      536926471,
      3888537888,
      1153537,
      1116818024,
      3003111426,
      3522440960,
      841566822,
      704673810,
      838980079,
      2449621034,
      654862626,
      3493151379,
      558891040,
      4268554239,
      2583822371,
      1214133068,
      755003418,
      547934465,
      1114178880,
      597705065,
      1112100186,
      1076429019,
      1616976073,
      1612712137,
      4267112447,
      1743617,
      1117408081,
      1213519878,
      1230326612,
      1625514144,
      4266326015,
      1751280051,
      3640672915,
      1629742982,
      654320385,
      2583773787,
      1262969315,
      1116955047,
      923287935,
      860618787,
      2583853083,
      3517727379,
      1773300083,
      3534242451,
      556269600,
      4160696356,
      2293291,
      843619075,
      1650682225,
      1760780643,
      1245736983,
      1184112641,
      578839266,
      1679949906,
      843710498,
      572485648,
      1083195402,
      155871269,
      1646330002,
      413819683,
      908093461,
      2416010214,
      3489677829,
      629204810,
      95250918,
      3523953331,
      1103053483,
      3687039,
      1103053486,
      2533507711,
      2550267911,
      3489874567,
      3523363502,
      3540009643,
      2449891,
      2016228684,
      3508153600,
      97059342,
      889261769,
      208748685,
      9005222,
      1745754225,
      3507372590,
      52103963,
      595616611,
      1671627099,
      1126000651,
      2187277,
      826811138,
      1126922253,
      1772318731,
      855742465,
      1746100643,
      1125646369,
      1292781155,
      891838480,
      573072099,
      1208693028,
      4026628139,
      537000255,
      3208671272,
      1881158731,
      1187047165,
      171066965,
      2656915799,
      179400496,
      3834380118,
      1343229244,
      268435201,
      1343229888,
      1343229636,
      122080,
      352336956,
      7710,
      963,
      5681,
      898416,
      4173920255,
      2686980,
      4160710656,
      1746992535,
      3178262821,
      3037733376,
      554519559,
      1208425891,
      4160714714,
      571342827,
      4026597409,
      1208285445,
      4182571007,
      1187036432,
      1343228540,
      1343229376,
      1797,
      499365136,
      721453019,
      1258672393,
      3506848408,
      856050436,
      721453019,
      4160737281,
      3172007897,
      1343229376,
      1343228540,
      1242346768,
      2144935251,
      3506907393,
      5972864,
      2224244745,
      4160696577,
      3172006311,
      3506776322,
      1208295936,
      808220634,
      4187944959,
      4290574335,
      1187047411,
      1343228540,
      1343229376,
      3044025088,
      493177873,
      1646491627,
      855735045,
      3623890303,
      1117401857,
      493015047,
      587364307,
      4160713507,
      536936399,
      1753473039,
      3490202251,
      2009210208,
      3523297931,
      1931616770,
      3640672907,
      536936459,
      721445411,
      3178287339,
      1343228540,
      2088941048,
      34765891,
      2093171482,
      68878351,
      2097365786,
      102464961,
      2105688851,
      1125188105,
      3125366304,
      3122331698,
      788640393,
      841797632,
      38358045,
      3826274,
      4160709347,
      671154105,
      1260048425,
      759130653,
      1243207976,
      1746075680,
      855722264,
      591355923,
      1259815837,
      1654874533,
      1243040534,
      595616291,
      1642266779,
      1633886976,
      4286511102,
      1755526463,
      425396653,
      1759731875,
      1625626973,
      3506908929,
      3154688,
      1626562740,
      4160713895,
      3187210349,
      3892077492,
      4285200383,
      1187047417,
      1343229376,
      1343228492,
      1343228540,
      1343228448,
      15895,
      15844,
      1343228700,
      5237,
      374128,
      4160636940,
      1755971559,
      293123,
      3640672921,
      570490905,
      4160684072,
      671154023,
      1241960457,
      1779648518,
      1754362147,
      449557211,
      4160708755,
      3178297453,
      1343229376,
      1343228540,
      5237,
      1258823936,
      492483856,
      1753380817,
      3490071178,
      570522369,
      3623889279,
      855971986,
      4160714714,
      3172007717,
      1343228540,
      1744980762,
      3037751641,
      1116340228,
      1749078289,
      3507365888,
      1763273114,
      3507110538,
      843841562,
      704673810,
      1775816704,
      1225859834,
      4160684178,
      3423271373,
      2215703535,
      1242478194,
      1116825618,
      721473809,
      570544140,
      1931102987,
      1943679494,
      1985622553,
      1989818910,
      2010788613,
      4277336063,
      4160702470,
      4085578667,
      3171977232,
      1343229244,
      537141248,
      1343228448,
      1343228540,
      1343228492,
      3037733120,
      4160702479,
      1209006457,
      4160692480,
      1208940917,
      721451587,
      578867203,
      43141900,
      554721306,
      4231460863,
      570444554,
      858325017,
      1879716136,
      1258844186,
      858325017,
      1879716136,
      3171971098,
      1343229528,
      1343229476,
      1343228600,
      1073848348,
      1343229888,
      1343229572,
      1258627712,
      3037725330,
      687890458,
      4160737283,
      4160748569,
      3172007879,
      1073848348,
      2013995616,
      3037732864,
      708853786,
      2992361747,
      1115912266,
      709024272,
      2295124237,
      3507104784,
      1208549409,
      4267374591,
      1225261090,
      4285853696,
      4161599487,
      3171950593,
      3522964033,
      4289001471,
      4293720062,
      1187047414,
      1343229800,
      1343228600,
      1310242296,
      1385664,
      90457780,
      1125515294,
      3506651950,
      4160692227,
      3187210751,
      1785096743,
      3491047936,
      789387711,
      503830546,
      2013777921,
      1713844225,
      771766785,
      1848037608,
      3489737472,
      3890428673,
      3489736960,
      822177806,
      3890035969,
      3522309632,
      666912358,
      46098486,
      3503637054,
      1187047384,
      1073840156,
      832784,
      537067521,
      4191877119,
      587473536,
      536870945,
      4160684114,
      3172007871,
      3037733872,
      415237659,
      4293720063,
      3171950592,
      537048336,
      4190042111,
      570827712,
      1712981339,
      587276800,
      1048593,
      4289263615,
      3187719440,
      650163571,
      91628545,
      4160692226,
      587594155,
      1181443635,
      2235869,
      2687011,
      4160692224,
      2016149397,
      3490005539,
      1746553603,
      43721664,
      3504947738,
      1187036531,
      1073840156,
      374128,
      4160684044,
      2752461,
      4160684064,
      570489235,
      1123076,
      4160684048,
      4160749433,
      3178299345,
      3037733872,
      415237659,
      4160692512,
      536936423,
      3044064528,
      786437,
      4289918975,
      537002025,
      4185454591,
      587473536,
      2105600,
      4160684114,
      4160749405,
      3178299317,
      3037733872,
      415237659,
      4293392383,
      3171950592,
      1266819712,
      72529392,
      1249992730,
      1746010118,
      2961506317,
      3560507282,
      1249779715,
      1283410302,
      1249861649,
      1249861648,
      1738688639,
      989805311,
      1818255362,
      3506192912,
      5382784,
      1705141282,
      1611745914,
      687892561,
      545315580,
      1612185920,
      4182702079,
      1266033153,
      1612325153,
      1620718179,
      47325866,
      1249075418,
      1746493457,
      3673958656,
      1611866888,
      1675830016,
      570499970,
      1700987163,
      1612335981,
      1818370818,
      3506192922,
      71311488,
      4180604927,
      1265181196,
      1658462592,
      854936424,
      1612329727,
      1265050113,
      1612335207,
      4160684361,
      1265040095,
      1139499038,
      3506440091,
      771761408,
      4160737281,
      1281555119,
      2116450,
      4160710681,
      1264711847,
      1746476448,
      4171429887,
      1281304065,
      3491704064,
      572542814,
      3670049,
      4265537536,
      1891312416,
      637608704,
      2846971,
      2466463795,
      3490136629,
      3670049,
      824189463,
      4026544137,
      637599277,
      1899700993,
      1929061120,
      3971843,
      3506973440,
      1330577441,
      3689039,
      4160631049,
      1263467921,
      128671867,
      555209743,
      1313620849,
      1246507273,
      409010224,
      4253349886,
      1246448458,
      1246453786,
      1263231059,
      1263231091,
      3506449665,
      1296708356,
      1626098250,
      1330258944,
      1263165739,
      1613365281,
      570515627,
      2483036992,
      4160618552,
      1313275221,
      2162722,
      2483036992,
      4160618544,
      595656013,
      5963809,
      2200633400,
      4245878782,
      2171776,
      3145819,
      4160652075,
      599850251,
      2200633435,
      1262105601,
      1490026658,
      3489802240,
      4160626944,
      872545535,
      3522440197,
      536890165,
      1261789291,
      1854005,
      855900185,
      1116954632,
      587846138,
      855861091,
      990603171,
      4160709667,
      1261435395,
      1692617263,
      1612335919,
      1244603168,
      1244618771,
      4160643091,
      1187052517,
      1073799168,
      1074184192,
      1074135040,
      16429056,
      1073774592,
      1073786928,
      511,
      1073786940,
      1073889280,
      1073905664,
      1073917956,
      1073782844,
      1074102272,
      1074110508,
      335556608,
      1343225856,
      1343229796,
      1343229621,
      1073741888,
      80,
      15897,
      1343229212,
      1343229464,
      15836,
      4021,
      1343229520,
      16184,
      1343228580,
      15852,
      1343229528,
      5929,
      15972,
      1343228396,
      15952,
      1343229800,
      2933,
      1343229844,
      1343228424,
      5901,
      1343291392,
      1343291524,
      536936448,
      70640,
      1343291536,
      3758154368,
      3758153984,
      3037743874,
      1763272920,
      4271437823,
      1074102272,
      3052882724,
      1260677146,
      1612343428,
      1776615426,
      1768108585,
      510556178,
      2449555486,
      3491047936,
      3489869312,
      4160684064,
      3187144973,
      425290146,
      3640672913,
      754981589,
      1789120756,
      2031831575,
      1523777576,
      671106968,
      3891187948,
      4241684478,
      1772251489,
      471360,
      1116826083,
      1430290,
      1074601561,
      3506455050,
      771751965,
      1776406787,
      4160711200,
      1780742547,
      1748597050,
      4026538392,
      3889757451,
      3342365,
      1118516032,
      2634142445,
      1187047403,
      1343229796,
      3489660948,
      1084,
      439800,
      4238800894,
      723482883,
      3768635392,
      1263888389,
      1117415466,
      3768242176,
      721451883,
      3767980032,
      863992617,
      1075445770,
      3489677849,
      2074861711,
      722418433,
      3767195904,
      1263291467,
      1751867427,
      1756061795,
      2079023267,
      3489803011,
      1986163682,
      654341794,
      723743527,
      3625504839,
      3493538586,
      721672205,
      722653265,
      1119604773,
      587321434,
      855929635,
      857437155,
      587232867,
      723247196,
      723439708,
      2675187,
      4237883391,
      724230154,
      3624652841,
      3492883237,
      724050177,
      2675175,
      4228446207,
      4160618544,
      3187211733,
      3505007407,
      3504876341,
      556066779,
      4160702509,
      555350909,
      1210843140,
      406847522,
      4235587584,
      1885545344,
      4160684072,
      3890609233,
      1210392836,
      4218222591,
      1610818307,
      553838580,
      554493913,
      4160702496,
      571276131,
      4026550560,
      3890871421,
      1209803016,
      4217042943,
      1226646024,
      554887157,
      4160702488,
      2227027,
      822944274,
      4234997760,
      1986491367,
      3889526439,
      2144476642,
      3500943872,
      1931616769,
      1944197266,
      1986146872,
      3886315171,
      2095784451,
      721567763,
      872927647,
      2011380481,
      1275651995,
      2105603,
      4246534142,
      553844768,
      4160630828,
      3886021911,
      1128420181,
      1343228540,
      1396855637,
      1343229376,
      16192,
      15883,
      15875,
      1258927376,
      1784302601,
      2014458409,
      3506448896,
      1242057735,
      474507281,
      1611688665,
      1658461258,
      1201687045,
      1187036432,
      1343228492,
      4145,
      4537,
      1343228448,
      1343228700,
      1269478903,
      2466342939,
      3556770779,
      4089438344,
      1336381279,
      3678464,
      4160627713,
      1319501251,
      3154176,
      4257150974,
      481501471,
      1252161500,
      2010913979,
      1406995,
      1117863961,
      3768766720,
      3506448642,
      687923402,
      828428631,
      3511960075,
      721465947,
      3725900,
      4221368318,
      489579,
      721840134,
      721997837,
      721473598,
      2150879557,
      2297108772,
      3707781795,
      1899692067,
      4235655166,
      2288574538,
      721553923,
      721670157,
      721539094,
      1267388723,
      1746478098,
      3505006848,
      3145762,
      4224380928,
      2998986725,
      3508938752,
      1759071107,
      2022406348,
      1125909028,
      3891253467,
      671134400,
      1266601999,
      1754997762,
      805390232,
      2015043139,
      3506645760,
      1882469123,
      3888803955,
      872567603,
      604301299,
      3889777014,
      2103135092,
      3888148531,
      721778771,
      722063364,
      4160671800,
      3758882109,
      1456677634,
      721455185,
      1265425911,
      1972961336,
      1231899244,
      4227659774,
      1265377920,
      1696203410,
      115055361,
      637588746,
      1332290561,
      755002813,
      772460548,
      3766669312,
      1704807268,
      81500929,
      4160673029,
      578879423,
      51530592,
      603481370,
      10197505,
      3490202138,
      1830505309,
      3674221312,
      578871422,
      101862233,
      3187107098,
      671119504,
      1263718404,
      2036033755,
      3518907011,
      4287035390,
      4225562622,
      2291394504,
      2102479436,
      3501467904,
      1108025854,
      1762841009,
      10203867,
      671111320,
      1749274795,
      3507759872,
      2016092768,
      3517202963,
      168986794,
      2992361889,
      3667798784,
      738228332,
      3723675,
      4209440766,
      1612474371,
      1896030978,
      2746196,
      671106968,
      3890598302,
      704678034,
      713084993,
      1228263520,
      687897929,
      3884241152,
      10504504,
      1745246272,
      1118992566,
      872534068,
      3522571269,
      2020206457,
      3490326785,
      3489671427,
      2288772979,
      3489671936,
      553838447,
      4225431550,
      2288773038,
      3489671936,
      499312487,
      704806866,
      4160673794,
      3886283959,
      2009280514,
      1110239136,
      553766923,
      1260482042,
      1704738850,
      508758128,
      1135690138,
      4226217982,
      6570917,
      3882235393,
      4281399294,
      3204993,
      1108550240,
      3880046592,
      721465947,
      2020334279,
      3489671936,
      2288772925,
      3489671936,
      2297227065,
      3489672194,
      620881717,
      2143498247,
      1117585464,
      4160635309,
      1745091195,
      1612530285,
      3874058500,
      3890020408,
      1343291544,
      1343229800,
      1343229844,
      1343225856,
      1343228396,
      16178,
      1117,
      1343228356,
      1343303680,
      1343291392,
      1343228424,
      4160664848,
      3172006877,
      1243264504,
      1612335898,
      2232480751,
      4089427570,
      1276677983,
      925368359,
      3000924219,
      3507694336,
      2282812293,
      2232480751,
      4089427570,
      1276284767,
      925368359,
      721451067,
      573100051,
      1208942625,
      4203409408,
      3758518334,
      2171432,
      4026550283,
      587266691,
      4085608507,
      2131984,
      4249548798,
      4085639122,
      3206580240,
      1187047374,
      16076,
      1343229372,
      1343229888,
      1343229572,
      1343229324,
      2416031223,
      4195809278,
      723548419,
      3768504320,
      1263757318,
      1117415474,
      3768111104,
      556289105,
      808189984,
      4275763198,
      1746094671,
      1611873025,
      1659070578,
      2050188514,
      1263309568,
      1612355840,
      1918509568,
      1616523777,
      1914267954,
      1671586786,
      2246292,
      844196209,
      2083546145,
      578777104,
      1073911808,
      671620688,
      3765491968,
      1128407043,
      2054637631,
      1118788741,
      620810593,
      1616713856,
      2017491011,
      2990538765,
      3674220544,
      1760755741,
      3512091307,
      412764982,
      2023201536,
      3507038978,
      1773291104,
      4227266558,
      4236310526,
      4160657409,
      3187145539,
      3494326016,
      860880931,
      2322463,
      637608450,
      1880765266,
      1918782248,
      3492293888,
      1244220200,
      1646486627,
      5972864,
      587227619,
      1633903266,
      1638222373,
      1227161632,
      4178376702,
      1755526463,
      425396653,
      1759731875,
      425525306,
      1625629448,
      1109344282,
      1260310531,
      1625055843,
      1209919436,
      1650488486,
      1623351428,
      4193581054,
      1209722820,
      327713,
      891833113,
      573072227,
      2016096556,
      4191219712,
      3208671278,
      570615734,
      2600525828,
      3500878594,
      1258824195,
      553803866,
      4160636941,
      553843343,
      4160636938,
      3886414475,
      1126158603,
      1343228616,
      1343229616,
      1343228600,
      16044,
      1343228100,
      15856,
      2837,
      15895,
      1343229528,
      1343229476,
      1343229572,
      2885,
      1275704688,
      1688226569,
      2181129,
      1667432453,
      573060392,
      2016096556,
      4187287552,
      1881677825,
      877903680,
      3178262560,
      1343228616,
      3673,
      1343229572,
      570434496,
      1620706651,
      1225083396,
      1728538,
      1611739892,
      1620713985,
      1187006320,
      2032384,
      50332184,
      4160730384,
      536936427,
      3187719440,
      587276960,
      89306384,
      1750229075,
      536889858,
      4160643091,
      3172006925,
      335552512,
      308728,
      2031637,
      1119098950,
      583062021,
      43141900,
      1108568091,
      31872e5,
      1109139051,
      456380680,
      3540337323,
      3735584,
      4200527871,
      3890878820,
      555745312,
      4200134655,
      22750080,
      3890354404,
      1073840156,
      374264,
      262159,
      460920966,
      1119099145,
      583062021,
      43141893,
      1108568091,
      31872e5,
      872480800,
      4200200191,
      3891148031,
      1073840156,
      3052413697,
      1113305221,
      2151395075,
      570434496,
      1620706651,
      1822059162,
      1633296902,
      47325920,
      570515482,
      1629113375,
      1747345562,
      3285900,
      1134175620,
      1125457923,
      4222679038,
      2466325250,
      1613046656,
      1617232155,
      1625645221,
      3523033857,
      570696448,
      1572889,
      4187289599,
      554181388,
      537019293,
      4160635661,
      2567043993,
      3507890433,
      1613111820,
      1133928550,
      638058547,
      1621508894,
      1625694210,
      4220188670,
      570565376,
      3670041,
      4185454591,
      1258562048,
      2953142298,
      587316720,
      1187047373,
      1073872904,
      1073840140,
      1258758288,
      3037724800,
      4160643096,
      570489739,
      1616530180,
      1633312986,
      1650090458,
      3171967706,
      1073799168,
      1073840128,
      4160730384,
      4160749545,
      1258618769,
      721446939,
      4160671745,
      536935693,
      1187036432,
      1343229796,
      1244378616,
      1611877163,
      1611876907,
      1261117954,
      1108568091,
      554029064,
      1612270377,
      102441936,
      1679450906,
      1679434240,
      5972936,
      3523033857,
      604578e3,
      621027840,
      100671745,
      989921323,
      1753469437,
      140196865,
      416432139,
      3522505728,
      3642960388,
      4160693952,
      4160749487,
      91684695,
      583018240,
      1748197559,
      1133726998,
      1125364450,
      587292723,
      1622343721,
      4160684088,
      570554685,
      2630140,
      4026548818,
      1259337779,
      1117284379,
      595644424,
      26948672,
      3521200796,
      532736,
      4188338175,
      4276680703,
      1186870529,
      1187006248,
      1073799168,
      2097728,
      1073803264,
      1074184192,
      1073840140,
      537140992,
      537141244,
      3037743877,
      1624777226,
      1208246553,
      4160637188,
      3207658011,
      1187047421,
      1074102272,
      7065,
      537141248,
      403289392,
      3758902621,
      3121838084,
      103039068,
      6562568,
      1080873728,
      3522837249,
      1080164882,
      1116221441,
      470866928,
      3039870256,
      1547911753,
      169619969,
      3506782637,
      822194781,
      1101683780,
      1566776084,
      889279827,
      822202875,
      3174093295,
      705185412,
      3027292986,
      973201436,
      1417895051,
      1180750331,
      1187006320,
      705185412,
      440652590,
      3522299803,
      436843632,
      138615813,
      1548014338,
      805400580,
      3540125827,
      2147768900,
      403255298,
      424811053,
      3540204048,
      3229141368,
      3539679760,
      3540059986,
      3222849816,
      3540058194,
      3221801224,
      5427209,
      2282476292,
      3489955843,
      805449986,
      2014040065,
      3161485315,
      1198540384,
      9609993,
      855710363,
      1187006232,
      1904441739,
      1900247371,
      1896053003,
      1891858635,
      1887664267,
      1883469899,
      1879275531,
      1198540384,
      2999535236,
      1125712395,
      1187045393,
      705185412,
      138662698,
      1879167745,
      2999529473,
      1125712395,
      3540060291,
      805470209,
      437995107,
      3121289426,
      470500121,
      3540466192,
      470594608,
      1186995213,
      974176314,
      3157316348,
      3539994450,
      5423114,
      3221410560,
      5427206,
      2147603202,
      805490690,
      1879166976,
      1198540384,
      446407429,
      855710363,
      1904297752,
      1895919937,
      1887531201,
      1879142465,
      1198540384,
      79764919,
      1174975749,
      3171567130,
      37752258,
      604047936,
      1126172132,
      3000118015,
      1111546112,
      721304065,
      981389825,
      671106928,
      3573564960,
      981353024,
      847249554,
      264521584,
      3573811172,
      3489672448,
      1111502849,
      973198339,
      3490846720,
      847369723,
      813748481,
      813748741,
      755028483,
      4247567,
      721304065,
      838982150,
      172023047,
      1125123538,
      1198539552,
      96477439,
      536930298,
      101009264,
      172020205,
      3890938496,
      336376451,
      335823715,
      1131197069,
      2995001627,
      69550956,
      421202980,
      336139264,
      46154568,
      1124927193,
      406851929,
      4343664,
      3489730066,
      3506514687,
      96472512,
      236060746,
      721408001,
      231330049,
      570492361,
      3557376065,
      3573563457,
      1116226130,
      3674266626,
      1112678912,
      1198530064,
      407454465,
      671142136,
      3891714808,
      3037733120,
      4287035391,
      864157715,
      1141560336,
      3674683927,
      3709413895,
      1137252289,
      130031617,
      3171958856,
      706757202,
      572578560,
      3171959056,
      3171950592,
      3037733120,
      4285331455,
      82954,
      974640366,
      1136778222,
      3706268168,
      3171958928,
      3039830528,
      3573950720,
      1124403149,
      973146184,
      570482704,
      374064,
      3491054349,
      369891277,
      3506782892,
      239337929,
      29377313,
      3891671559,
      524293,
      842875474,
      553705476,
      572372272,
      620763730,
      4283824127,
      553696560,
      671135024,
      572447477,
      130357842,
      3891464256,
      1185162496,
      687923213,
      3758480386,
      3657640448,
      1115626377,
      3758168338,
      454171017,
      1130841700,
      3406830528,
      3523217508,
      1174811905,
      1175404846,
      140788015,
      3049277296,
      4293064703,
      4293326847,
      327603196,
      282203023,
      1129792342,
      1130841700,
      322900790,
      428415936,
      3049307584,
      4291885055,
      4291950591,
      687920124,
      428465154,
      3758168850,
      420617097,
      274993270,
      3891122677,
      555267376,
      4285134847,
      153373789,
      3674020608,
      3573356800,
      6619266,
      553666643,
      3674358434,
      1111497554,
      13821946,
      604087125,
      4291164159,
      570437897,
      620765952,
      4161597440,
      4277008383,
      4275107839,
      4161204224,
      3036735375,
      4292409343,
      3170911752,
      124003329,
      3691201184,
      1117799012,
      1198578944,
      1198522400,
      4160730480,
      3784114121,
      555267376,
      4281464831,
      1245451265,
      348734289,
      273232129,
      21148674,
      1128351801,
      1211701842,
      2739413248,
      4160701388,
      1141440400,
      3882138628,
      4160730416,
      130723,
      1228133397,
      4276025343,
      3540062289,
      272642305,
      1174516738,
      10177326,
      449386688,
      2738561536,
      4160701396,
      1175584648,
      1293316,
      587196233,
      3039881211,
      4292933631,
      3691653958,
      726024795,
      1210375174,
      822625112,
      436736265,
      3879215621,
      587154368,
      3039881013,
      4269078527,
      4268685311,
      4268816383,
      21561664,
      308549844,
      3557438465,
      3657767636,
      1092633188,
      3540790300,
      3758757824,
      740049185,
      671142663,
      1209260547,
      1078466505,
      399040531,
      570482705,
      3657574400,
      1112097344,
      2735557133,
      4160693249,
      1175519046,
      411322890,
      444912130,
      446747648,
      570439681,
      1187047169,
      326016436,
      5909,
      372130559,
      748557770,
      93569721,
      23258160,
      1686629713,
      995675660,
      526087672,
      267050316,
      134043372,
      67087032,
      33551700,
      16776876,
      8388564,
      4194300,
      2097148,
      1048576,
      524290,
      1179625964,
      1179625965,
      548494836,
      269846812,
      134392900,
      134392901,
      67130724,
      33557164,
      16777556,
      8388652,
      4194308,
      2097156,
      1048576,
      524288,
      524291,
      1079069369,
      398767472,
      236060738,
      721408081,
      399364178,
      236650571,
      738185297,
      1320407122,
      1076969520,
      1127233025,
      1080050481,
      453001321,
      446503753,
      3557628628,
      3657968670,
      1258784,
      1084882954,
      3758833953,
      532992,
      1302538,
      3758563840,
      3673632030,
      144416,
      1093157026,
      3491305536,
      3489861569,
      1112687552,
      805425408,
      1118837174,
      412275204,
      989937984,
      3556393648,
      3540125760,
      704655361,
      738119689,
      130667018,
      98255880,
      3178251288,
      3506186752,
      138471394,
      3891396672,
      130603521,
      34127216,
      96481535,
      975224176,
      3886815506,
      1143079442,
      992012201,
      3886815579,
      1143669275,
      1187047337,
      1174582656,
      265437258,
      1184237522,
      4784192,
      3493662210,
      3493604095,
      3493596683,
      3493538815,
      1065359575,
      34144768,
      172558912,
      1184110658,
      164301250,
      1128809306,
      3540126866,
      3556780032,
      37958145,
      38931904,
      1147148416,
      3507359169,
      3526045694,
      3540058203,
      805425157,
      100611841,
      1148208184,
      805420416,
      4196416,
      922871798,
      3524472830,
      3540125760,
      721432577,
      436195333,
      96417537,
      1148208184,
      138460544,
      3891658816,
      34748944,
      990963648,
      3888185883,
      922868242,
      805490958,
      671288768,
      3758477578,
      922868234,
      805425414,
      3489861056,
      96477185,
      3179299952,
      3179300464,
      96477439,
      3179299952,
      604091760,
      98845286,
      173146698,
      164840226,
      103622096,
      1718314542,
      3002273222,
      171967040,
      231293728,
      171327566,
      1865222134,
      687911625,
      704630832,
      721473580,
      738185273,
      442224682,
      167850877,
      201933673,
      1311680,
      453264204,
      1131156132,
      55120932,
      252451081,
      822464776,
      3540977932,
      41945289,
      440419153,
      3758674954,
      822686465,
      3540322636,
      37751049,
      440419153,
      872535040,
      3523816446,
      408946137,
      3178240384,
      3507235839,
      96477439,
      3178251056,
      475650810,
      241291525,
      536990467,
      1127220672,
      3194224,
      1187036528,
      4305936,
      34198074,
      570493513,
      411633106,
      3493465538,
      3493210879,
      273822333,
      4838144,
      223061018,
      164125924,
      1130382176,
      1130369792,
      35918656,
      883563044,
      1128267808,
      168496064,
      318784344,
      356533088,
      1130568228,
      1575899,
      38355776,
      289413640,
      31146820,
      806360032,
      1141051776,
      1176294150,
      1130643812,
      453575689,
      855757824,
      416286162,
      1198570512,
      3489926665,
      96475072,
      230746104,
      264300539,
      3891464128,
      3150568177,
      2543756976,
      2189855633,
      2147483648,
      8388607,
      604091888,
      1080231908,
      1187045377,
      218936816,
      510005199,
      461964598,
      3540190564,
      1111507913,
      822203136,
      3489860964,
      183901286,
      467980295,
      8331264,
      126426233,
      1015026313,
      220005156,
      510529503,
      463144246,
      3540190573,
      1112687579,
      855757568,
      3489860973,
      183901294,
      468570119,
      8331776,
      127605883,
      1031803547,
      456065837,
      3562543974,
      773867172,
      924899910,
      1086062612,
      1086128157,
      1093878002,
      411058986,
      264978777,
      1137299461,
      570442688,
      1095778916,
      1180844369,
      3509062989,
      3506900237,
      3491702784,
      1094719780,
      973160777,
      3505982733,
      3540385892,
      3540004865,
      738210049,
      138465537,
      973144128,
      479515659,
      3506703076,
      1141966098,
      1142491099,
      131710448,
      1125731104,
      131719168,
      3186630656,
      3520932096,
      3520801792,
      838974960,
      138414022,
      1126696909,
      771754057,
      3889811681,
      3660131900,
      926957088,
      1086062612,
      604098560,
      1125400818,
      1085997082,
      399721244,
      1185736620,
      3657969440,
      276e3,
      868532,
      1090011317,
      1126711609,
      792520613,
      1059117580,
      276032,
      3489677492,
      1090003969,
      541444,
      1124876465,
      3890878401,
      1638416,
      3885245440,
      2146435072,
      218936816,
      87432806,
      182852489,
      224658788,
      476434434,
      3489925869,
      553721856,
      1015022857,
      1185153828,
      510070044,
      467338559,
      90442471,
      3489795428,
      183311461,
      570478596,
      85664513,
      52706432,
      1147420791,
      2995041431,
      1131721366,
      1132334087,
      1131351061,
      1130934912,
      3540129846,
      67117057,
      70260799,
      419433525,
      1183072637,
      2996482696,
      202130256,
      203375458,
      2995667836,
      429015934,
      637653762,
      430179382,
      202834966,
      1097275446,
      2994846721,
      1129427610,
      1130499076,
      1130105883,
      1129886336,
      3540129810,
      67117057,
      68163620,
      406850579,
      405619043,
      536887646,
      3154526535,
      2996023944,
      202130264,
      202523491,
      2995340116,
      408634193,
      553767682,
      409207817,
      203031577,
      1096947721,
      1096161389,
      1095180288,
      49921048,
      1125191026,
      225051376,
      49103632,
      3506638090,
      1094719853,
      989937993,
      463162898,
      1119027318,
      7197198,
      805425927,
      1097934336,
      1127564902,
      138465537,
      85655616,
      132389065,
      3186639905,
      855759371,
      805425414,
      822202628,
      3489729871,
      3891398729,
      536872929,
      906083824,
      536872241,
      59371,
      1023,
      219985392,
      88022631,
      182918107,
      224658788,
      476499970,
      3489925878,
      587276800,
      1015022875,
      634389284,
      637535789,
      1714308086,
      1718487326,
      435556302,
      4802228,
      3489795407,
      183901310,
      536924163,
      1061167360,
      457048895,
      1152647350,
      92225281,
      139008969,
      906063662,
      43780214,
      1126501781,
      334316405,
      330122101,
      275592449,
      460719094,
      46969868,
      1126960453,
      2998121122,
      203899738,
      204817275,
      2997109615,
      421217132,
      604099330,
      423560228,
      203228188,
      1098717348,
      1097668900,
      2995886592,
      1130476204,
      1132203031,
      1130302507,
      1130017426,
      3540129956,
      68297217,
      69343423,
      408030243,
      2617327995,
      421217132,
      31002194,
      21250826,
      2994805408,
      1129427634,
      1129976835,
      1131613238,
      1131917959,
      433199062,
      1098786560,
      429589558,
      202769431,
      1096685695,
      418190963,
      637534707,
      1098199936,
      3506835369,
      174653540,
      173737448,
      3523822360,
      570744879,
      864044180,
      178864501,
      177931688,
      3542500120,
      1095319872,
      2583692324,
      891649,
      459555669,
      451167043,
      2995171989,
      202851189,
      201540478,
      2995929951,
      414597978,
      570544898,
      415171602,
      204670002,
      1098586450,
      1100759634,
      3556912128,
      805380608,
      138428753,
      1125124042,
      2952923209,
      131548770,
      1264128146,
      1264130258,
      3523429018,
      411632914,
      3186629065,
      704651264,
      3791873,
      855752176,
      3891594521,
      553703943,
      264888327,
      223479753,
      315215875,
      1229905921,
      536872201,
      1187006320,
      3539075146,
      973147474,
      1117408072,
      3052458730,
      453575956,
      3540060242,
      1095309312,
      416417947,
      1184105746,
      206218305,
      151739554,
      1129530195,
      1129517851,
      34739035,
      1252050,
      190530395,
      1130563660,
      1129518043,
      855709147,
      449974363,
      449973267,
      1130037267,
      226755209,
      2995602209,
      1131786910,
      1132334095,
      1130302491,
      1130148492,
      3540130102,
      69477377,
      70523199,
      425987123,
      27083131,
      1126960804,
      2997171232,
      337920853,
      204292948,
      295967076,
      454165458,
      2995696277,
      202851189,
      202130302,
      2995995495,
      418792291,
      587322114,
      419365915,
      204735539,
      1098651995,
      1097079003,
      587208923,
      2996715875,
      2996650870,
      1132268575,
      74204031,
      430181357,
      33964413,
      456525967,
      125649327,
      1097730294,
      2996155060,
      339166060,
      202523517,
      2998289239,
      401228630,
      637540781,
      68305266,
      70129855,
      422972458,
      839401850,
      3524858194,
      94112413,
      420485073,
      1147224425,
      48624,
      1021,
      2046,
      2047,
      3604999160,
      3099510221,
      2762517938,
      2509872288,
      2324533138,
      2172880264,
      173883730,
      399574492,
      1095571732,
      1130561579,
      1131852454,
      203928226,
      1132413818,
      198313041,
      1098520969,
      416422098,
      1112081792,
      3556917648,
      872489728,
      140525917,
      132974697,
      1147224872,
      3050356208,
      3050364945,
      5001139,
      3489729892,
      3506586300,
      218701824,
      6030601,
      3489729892,
      3506586300,
      219881984,
      637601051,
      3557572683,
      3573563467,
      1117340278,
      1116786947,
      3540113411,
      3690997248,
      506479222,
      1124842960,
      1124276443,
      3505734419,
      3673565440,
      1178920948,
      1180059213,
      3035645535,
      3169863536,
      1185498784,
      1186678450,
      1180845936,
      1184156184,
      704661082,
      3758414624,
      3390588514,
      687883924,
      415291930,
      1180385633,
      1180451131,
      1179795636,
      1126318330,
      1179469380,
      1097548130,
      1184450192,
      1085490731,
      1090273597,
      1179796252,
      1101153883,
      1183990187,
      1198540443,
      1101077184,
      1094403659,
      1085556300,
      1090143810,
      1179927330,
      1096959581,
      1183990123,
      1177241243,
      1094533299,
      1125925116,
      1179338306,
      1101742498,
      1184450192,
      536889200,
      1198530816,
      3036684800,
      4026544672,
      587818,
      570473728,
      841004288,
      4163956736,
      3170893832,
      3036684544,
      4161073152,
      553705502,
      3571848643,
      1183626512,
      4200387,
      3490319874,
      3490458367,
      981409361,
      440403465,
      448807e3,
      117444865,
      536928287,
      196609,
      1138277648,
      3171959769,
      3036684800,
      4161597440,
      1117394890,
      3170947328,
      553731032,
      1078003657,
      570473728,
      3569227019,
      1184150800,
      4172869632,
      872485908,
      553703936,
      1147279307,
      3557571124,
      3657902604,
      1083244548,
      1112686736,
      1087648288,
      3171959585,
      1138312152,
      841006352,
      1175245831,
      1112686740,
      1091645984,
      1126187216,
      572688,
      840964041,
      1112724483,
      1091580448,
      1621264,
      3171942425,
      131796931,
      235536449,
      721408007,
      151638024,
      411650621,
      121651993,
      1656688,
      1198530560,
      415844666,
      4909050,
      1262030162,
      3709016786,
      3659410175,
      264963538,
      1125779419,
      255852739,
      172557065,
      1125139208,
      3540058203,
      805425153,
      138626928,
      1198576379,
      264818690,
      1198524352,
      319947530,
      3522703873,
      705105730,
      570544629,
      587194368,
      33558472,
      96475264,
      553666416,
      553648138,
      553705476,
      398524426,
      570482691,
      3758433024,
      399188480,
      1079591e3,
      1100552896,
      1276949808,
      687872674,
      119043,
      536924176,
      357317152,
      3523531026,
      402668033,
      223101257,
      1276498938,
      3523494562,
      411632914,
      415827931,
      1137884464,
      536874322,
      3891601664,
      973198339,
      1095309312,
      839636475,
      180356420,
      1126696269,
      6556361,
      604033027,
      1096892768,
      3554732001,
      3891791940,
      2047,
      939524096,
      2146435072,
      896,
      1074,
      2046,
      265030922,
      85663315,
      89266889,
      1137300227,
      3540009536,
      223490305,
      475254787,
      3490122459,
      536877842,
      476119140,
      310970249,
      51526272,
      449989474,
      839010160,
      705483813,
      621926940,
      727725,
      839401771,
      406791,
      1083195630,
      1127301265,
      1130614e3,
      587207962,
      1129660762,
      1129792342,
      317981375,
      427165046,
      401424743,
      461379967,
      1198539193,
      536879628,
      4790217,
      84488449,
      34203611,
      1125715459,
      1112736256,
      3557306912,
      1092157452,
      1087914132,
      570442528,
      1095844176,
      542576,
      991958985,
      3589354016,
      553656320,
      1198531072,
      4160730608,
      4026596950,
      1183119389,
      4164874240,
      1180742659,
      4166578176,
      4160732172,
      3832872528,
      4160730608,
      4026596934,
      4026595341,
      3758553135,
      4160730608,
      4026596926,
      4026595333,
      4160747589,
      3186687550,
      4160730368,
      2754740095,
      4288149503,
      1294803968,
      131223085,
      1140249346,
      1097220717,
      3523477586,
      1185105570,
      1186023080,
      1184948227,
      1185564321,
      2758756019,
      654395044,
      4160693791,
      922877483,
      790707713,
      3170947577,
      2995013209,
      1131197069,
      1131746310,
      1130238987,
      1130017410,
      401217709,
      1137891072,
      414581778,
      204145706,
      1098062098,
      1179207232,
      396034205,
      1126829970,
      1100562832,
      3875283518,
      2995013193,
      1131197069,
      1131746310,
      1130238987,
      1130017410,
      401217709,
      1137891072,
      414581778,
      204145706,
      1098062098,
      1180255824,
      396034205,
      1126829970,
      1096368464,
      3873317438,
      1023,
      2649771451,
      922113733,
      20861,
      1335578,
      690309,
      1647099,
      4160730608,
      1296104902,
      1076625420,
      1118621697,
      218747138,
      536872201,
      1076625436,
      1118621697,
      219926786,
      570426651,
      49096192,
      3573820160,
      1080763906,
      3556786281,
      424624758,
      1117377796,
      906091788,
      3758309481,
      3657908923,
      1080770049,
      1048583,
      983098,
      3866649,
      704689216,
      721473807,
      6082570,
      872486244,
      5034249,
      872486244,
      956420354,
      3758242561,
      553656320,
      4160741422,
      574553009,
      4261672959,
      1183532674,
      553656320,
      570508928,
      1183909778,
      1185195037,
      639575809,
      4253153279,
      1040267009,
      3522768673,
      1179862602,
      604060172,
      654313316,
      1771602,
      1100207109,
      1098455296,
      3522627684,
      1096015876,
      1102650112,
      3522234468,
      273221582,
      1127221312,
      771800128,
      1275711498,
      3573632265,
      1139622884,
      3506505718,
      1097406720,
      1097406720,
      4160692797,
      4160749136,
      3186687308,
      2146435072,
      2287612045,
      843314856,
      1639665513,
      497837829,
      2520805041,
      263043836,
      2869681010,
      133525158,
      3852451129,
      67021686,
      3130483275,
      33543515,
      3722155222,
      16775850,
      1458498141,
      8388437,
      2864150382,
      4194282,
      1431681980,
      2097149,
      2863312350,
      1048575,
      4116010351,
      524287,
      4272597675,
      262143,
      4292171093,
      131071,
      4294617771,
      65535,
      4294923605,
      32767,
      4294961835,
      16383,
      4294966613,
      8191,
      4294967211,
      4095,
      4294967285,
      2047,
      4294967295,
      1023,
      0,
      512,
      0,
      256,
      0,
      128,
      0,
      64,
      0,
      32,
      0,
      16,
      0,
      8,
      0,
      4,
      0,
      2,
      0,
      1,
      2147483648,
      0,
      1073741824,
      0,
      4160730608,
      2757033479,
      4263507967,
      3657705728,
      1294027808,
      1097406720,
      3020175873,
      2790401793,
      587276800,
      3459254171,
      453002932,
      3557507497,
      908083838,
      1094516765,
      1085538332,
      1090387990,
      1096958772,
      3758178667,
      1097406720,
      922830438,
      3521654561,
      2996744837,
      336020341,
      202982270,
      2995012431,
      401687372,
      603986230,
      67715425,
      70523007,
      425987121,
      262422905,
      1126170760,
      411047817,
      3154395481,
      842941010,
      4253022207,
      48624,
      4101234283,
      744261117,
      5223920,
      360698448,
      922865742,
      4160737359,
      3020225971,
      230818377,
      37765905,
      2787845889,
      570443444,
      1115562752,
      865824,
      803133,
      409780,
      1127497982,
      1095582020,
      3506769838,
      2687008,
      3459270246,
      1101732626,
      1151607816,
      790705921,
      9032167,
      403837065,
      3162521931,
      3423839255,
      1131951873,
      1132217209,
      315163983,
      432019405,
      44515689,
      399316388,
      1097603529,
      411047901,
      1097613657,
      399319614,
      3490202284,
      118360320,
      151601968,
      1127286566,
      973345060,
      4160743411,
      3186687270,
      536889602,
      1224916464,
      3186630656,
      4293918720,
      2146435072,
      47274,
      1302123,
      1044387,
      726817,
      3214429171,
      435364844,
      3444379862,
      239598563,
      2327624058,
      126468571,
      36459724,
      65095192,
      3884134405,
      33040816,
      2279612190,
      16647493,
      2889981476,
      8356009,
      1164056449,
      4186133,
      2846560486,
      2095106,
      1430608008,
      1048064,
      178891460,
      524160,
      22365526,
      262112,
      2795947,
      131064,
      349509,
      65534,
      2147527338,
      32767,
      3758101845,
      16383,
      4160750251,
      8191,
      4261412949,
      4095,
      4286578699,
      2047,
      4292870145,
      1023,
      4294443008,
      511,
      4294836224,
      255,
      4294934528,
      127,
      4294959104,
      63,
      4294965248,
      31,
      4294966784,
      15,
      4294967168,
      7,
      4294967264,
      3,
      4294967288,
      1,
      4294967294,
      0,
      2147483648,
      0,
      1073741824,
      0,
      1162104393,
      538976344,
      5067848,
      1330007625,
      843470175,
      5527636,
      1886609746,
      1920099682,
      1766858873,
      844124672,
      1869562400,
      17170548,
      1343229376,
      1343229420,
      1101,
      10,
      3187671300,
      79,
      12,
      14,
      1,
      262143,
      16776963,
      512,
      0,
      50331395,
      134218240,
      922880256,
      66048,
      67762816,
      134348800,
      117460998,
      1073905925,
      84344832,
      4194818,
      17041664,
      16712192,
      84344832,
      4194819,
      2214921984,
      16386,
      17826066,
      1073741824,
      208522,
      33620224,
      3187671299,
      1343229464,
      1343229520,
      1301298411,
      1313429331,
      3223092,
      67586,
      131074,
      8517632,
      65537,
      1,
      262143,
      2686976,
      1375731712,
      1378699600,
      538980944,
      1095114784,
      540422484,
      4276822048,
      16777216,
      790528,
      33556480,
      134512648,
      2176,
      536870913,
      71303172,
      3187703808,
      28,
      9045,
      9417,
      6285,
      2729,
      6341,
      6141,
      15812,
      15825,
      1343229621,
      540165717,
      1953460034,
      1684107116,
      1981837925,
      170929714,
      1701080909,
      1377843820,
      1651536737,
      2037543525,
      543772704,
      171069522,
      1918988098,
      1145646436,
      1347559482,
      1347562825,
      50596402,
      3187672073,
      1343229528,
      1343229476,
      33685504,
      32,
      541675602,
      1347551740,
      537459506,
      4247914233,
      1006699030,
      1819112552,
      1701329982,
      1010721889,
      1635018093,
      1953785888,
      1902456176,
      1031170421,
      1717924386,
      1752393074,
      1868767266,
      1852142702,
      807550324,
      1280464187,
      637282109,
      791624307,
      1886609778,
      1920099682,
      778662009,
      795701091,
      1769366884,
      1378837859,
      1983853136,
      1769173605,
      1631415919,
      1667392097,
      1701078115,
      661022309,
      1010708258,
      1651374639,
      1048142959,
      1768187218,
      1952671090,
      543649385,
      1008758644,
      1702002685,
      1046529638,
      792498673,
      1651637601,
      792488956,
      3187731451,
      3187719680
    ]);
  }
});

// node_modules/rp2350js/dist/cjs/bootroms/bootrom-rp2350-a2.js
var require_bootrom_rp2350_a2 = __commonJS({
  "node_modules/rp2350js/dist/cjs/bootroms/bootrom-rp2350-a2.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.bootrom_rp2350_A2 = void 0;
    exports2.bootrom_rp2350_A2 = new Uint32Array([
      4026531840,
      137,
      761,
      761,
      33715533,
      7699668,
      1126694965,
      808591401,
      1377842226,
      1651536737,
      2037543525,
      543772704,
      6583372,
      119078532,
      1138030151,
      3758573188,
      3540003344,
      1213149954,
      1104150674,
      404426496,
      2287634456,
      1166324056,
      1108005362,
      1074909424,
      3523414089,
      3556444242,
      3891868418,
      4272168216,
      1198524216,
      926744086,
      4160730376,
      2281766875,
      4261854220,
      1192765244,
      813713471,
      1094775903,
      578838529,
      4110442562,
      1610690560,
      818432058,
      587669761,
      1688269380,
      1977742919,
      4031758398,
      1744912464,
      1228258089,
      1879307681,
      2282419072,
      3221496320,
      3522970248,
      4026746509,
      3060972361,
      3892100912,
      3341942296,
      1830862624,
      3556444224,
      3003674016,
      3341942280,
      3206563696,
      3342204441,
      143224097,
      1700844537,
      4262051648,
      1193854773,
      1327611680,
      109900055,
      553656325,
      312603200,
      52425137,
      3996173839,
      3589404432,
      4031725072,
      553927760,
      1839292601,
      118550156,
      4034881778,
      3963814686,
      1830889328,
      3539208265,
      90960559,
      4160692224,
      4004315091,
      671156016,
      4160737772,
      4004315085,
      1614284593,
      4291360767,
      120778412,
      4160702085,
      4004315075,
      4061071155,
      4160685319,
      553713597,
      1613848761,
      4004274417,
      1199572788,
      57528,
      1250453606,
      3758157064,
      1074659852,
      3214942976,
      4262901239,
      2483111737,
      1276575879,
      1613182725,
      1293305372,
      3119823275,
      1746094612,
      3573286811,
      1612663569,
      4261845761,
      2953000761,
      2970205680,
      3405903889,
      3221551301,
      3108256513,
      3505072896,
      1747854336,
      1820390422,
      738250993,
      66507e3,
      721474820,
      587256309,
      3891816494,
      2970249390,
      1795291138,
      3889511425,
      1074597888,
      1074593792,
      3210748677,
      4098864392,
      553656834,
      1342238799,
      4179488771,
      587396175,
      124841027,
      1116927055,
      1293306645,
      4121125018,
      1276457983,
      1939142051,
      537027756,
      1243023105,
      990692103,
      1226186755,
      3272034838,
      1115747407,
      4173548302,
      1259217536,
      813758867,
      3674811136,
      4026736897,
      1083245087,
      1242171739,
      1730936987,
      1355900588,
      1900737615,
      4027009031,
      3204513450,
      3758288128,
      1074135040,
      2899181722,
      3758153984,
      1343226880,
      1074143244,
      1074659328,
      537403361,
      335527936,
      335544289,
      3204497344,
      2583751133,
      4110699586,
      637564234,
      1118618688,
      1789907964,
      125300887,
      3999323138,
      3758454576,
      4111748156,
      3292550528,
      3556524716,
      4173745722,
      1329045504,
      1722872388,
      3346058864,
      4085892867,
      4085483530,
      4003694600,
      1200621364,
      3892166448,
      3993026048,
      3992979232,
      4270130976,
      3020097310,
      4174399531,
      553650176,
      3963684800,
      400033648,
      124841025,
      651731,
      3963688896,
      3154315120,
      722731099,
      3538110108,
      926219797,
      2735060232,
      2283488355,
      121568933,
      3154659224,
      926219781,
      3204496640,
      855711633,
      859899605,
      89202553,
      907097669,
      912471519,
      119209604,
      3523618824,
      2969641923,
      1242899365,
      536892547,
      4034912257,
      4272160772,
      1198524218,
      119340676,
      1208792321,
      55900368,
      2416029960,
      940367873,
      4272197632,
      3170961212,
      3342396948,
      1611155721,
      1611155721,
      59313033,
      1133537418,
      3993293308,
      1198573368,
      1074659328,
      1343225856,
      3758157064,
      1074660336,
      1073881088,
      1073885184,
      3204497360,
      1106307373,
      4270016005,
      603981596,
      407330844,
      3206038177,
      637615873,
      201519183,
      4092535043,
      3106963461,
      2157245423,
      234941039,
      235008030,
      3896889355,
      3897029760,
      3896899200,
      3897031808,
      4003721600,
      4031711036,
      4092530177,
      671121413,
      4092580150,
      4027613332,
      3490252801,
      4106283077,
      4139837511,
      4240500805,
      4055951431,
      121433763,
      3628090045,
      1115964976,
      3964457277,
      4055177072,
      3543687040,
      1116162082,
      4003713565,
      220202813,
      1089998807,
      126976,
      218697687,
      4026614009,
      3995074817,
      4026738448,
      1612249437,
      704669722,
      3963935267,
      4003686256,
      1177028414,
      2180049085,
      134279247,
      1242818516,
      3641983637,
      1384183042,
      3624944279,
      1821395472,
      4196428945,
      4194430990,
      4089573640,
      4026532160,
      4026728449,
      1612249403,
      121499299,
      4003719130,
      4031711037,
      1612321475,
      3999295515,
      4003673904,
      4033808190,
      3889431817,
      537403392,
      1343225855,
      1074135040,
      554442752,
      4270129154,
      92800784,
      1612204808,
      9586696,
      1225278216,
      1481782028,
      168362513,
      3272019474,
      3272028936,
      120651429,
      3204466544,
      1074593792,
      1610641920,
      18736,
      302051904,
      1224950544,
      823249164,
      1124628489,
      3759612161,
      1074660160,
      1111498756,
      4261779713,
      3172341554,
      3037939235,
      1194524181,
      121934849,
      258265842,
      16779520,
      604521248,
      4026549152,
      3891001349,
      4026578177,
      3171088385,
      4262770167,
      2483111732,
      3963919368,
      620758896,
      1277568514,
      1613054582,
      1622035749,
      909255951,
      1074151429,
      3507039501,
      1294121326,
      1776640485,
      1079329389,
      1650680357,
      3759825570,
      1638097250,
      2837020,
      656453998,
      1077805062,
      3489677880,
      1327048195,
      1845454334,
      3489809079,
      1111498756,
      755032093,
      4064334305,
      1768305496,
      1423329811,
      4064305637,
      570504168,
      1617118027,
      1796819728,
      3506586129,
      1666785548,
      570516250,
      1612335885,
      98247552,
      4064305187,
      1075319552,
      2600581400,
      926219780,
      3207642622,
      3204507640,
      1074626560,
      1073840128,
      2953298131,
      1074921724,
      1074659328,
      1074823168,
      1073782804,
      4262928672,
      587253563,
      4262977540,
      706363,
      30089474,
      2961552880,
      851972,
      2466353664,
      1326990950,
      234900248,
      587292795,
      4160700440,
      597753231,
      170132004,
      1126545956,
      56341162,
      1125780525,
      1618625323,
      1618683328,
      2600542720,
      4160723200,
      44957054,
      553667340,
      2869059707,
      2235868,
      4160692993,
      570555764,
      1108572195,
      1258803203,
      1110140955,
      4261925102,
      2953144123,
      3204496880,
      1074593792,
      1048582,
      1048581,
      1073938476,
      101261584,
      403246090,
      805368384,
      3052413696,
      962697,
      2466549762,
      926219799,
      2600637191,
      3557296091,
      2550307588,
      4235259905,
      4261911303,
      2953393972,
      412073456,
      3627238073,
      90449024,
      3543089825,
      89858960,
      3626713759,
      595628805,
      2425819,
      1118705892,
      3527463,
      3640672934,
      2533425189,
      3640672935,
      2600571905,
      3624157867,
      1117559557,
      536924651,
      2680792,
      4198035456,
      2550239235,
      4026546177,
      2584017459,
      416488363,
      805411331,
      2567117442,
      4026636290,
      671153207,
      3888369894,
      1111498762,
      1118824384,
      3890205401,
      2961815024,
      2466512902,
      926940692,
      1266717447,
      595880088,
      1132724252,
      3640929407,
      3489808920,
      1113859091,
      595648590,
      1074987611,
      509121281,
      3000713603,
      595628803,
      1074987675,
      2466250776,
      1094926915,
      855703560,
      213208,
      2996117632,
      1115816640,
      3772240640,
      2466388203,
      50393665,
      1117428226,
      3771717888,
      587307520,
      3103933233,
      1716994,
      1108033546,
      3771191296,
      2466587394,
      2978192129,
      554584931,
      2550489818,
      4267110402,
      540680476,
      4266848258,
      557785610,
      4026540090,
      587463765,
      2600637189,
      3625009835,
      1467018307,
      2600543232,
      553693491,
      4026671106,
      570555967,
      1658473300,
      4261714695,
      2111295,
      3186667529,
      2771281,
      160565675,
      9568411,
      1481791579,
      687905028,
      3765492224,
      1124796569,
      1074471171,
      687905028,
      3765492480,
      1212686595,
      2583904273,
      1610763335,
      420610218,
      2583914519,
      2584043522,
      268058643,
      1125320658,
      3489671936,
      2583945326,
      1099046480,
      1074409986,
      661711939,
      721459969,
      2600521817,
      3495176960,
      1896149572,
      2285117968,
      1076087048,
      1079517184,
      3522953307,
      1083379651,
      1125921281,
      3522374166,
      1134755899,
      44347675,
      1139017892,
      1135020580,
      3511299840,
      557580330,
      4026540034,
      557710315,
      170532866,
      4226215936,
      3735586,
      4026540034,
      170064865,
      537010433,
      4225560576,
      555748386,
      4026540034,
      1277033431,
      1617120032,
      4213764103,
      1617120031,
      4213501959,
      102459811,
      1260246264,
      4027015267,
      2600532765,
      587379155,
      889264374,
      553903981,
      4031725579,
      2550407471,
      121695297,
      143779722,
      570639121,
      1748297611,
      2600527807,
      1242673451,
      412811371,
      2150860827,
      1614276581,
      3890422532,
      1113859076,
      605218647,
      3881189988,
      3876201477,
      3876070411,
      1074661376,
      1074921724,
      1074921472,
      1074925864,
      1075003392,
      1614414080,
      1346027264,
      1614414336,
      1074987008,
      596308047,
      3187730146,
      2962470384,
      954368,
      4263023105,
      2466527026,
      2583765855,
      2466332691,
      127769344,
      621531137,
      2869026892,
      604082952,
      2835882752,
      2466681605,
      1261671175,
      3490202146,
      37757056,
      1211207685,
      1615344642,
      818937880,
      1211064456,
      3573680021,
      1363673253,
      123024385,
      634443019,
      1747781165,
      1088973120,
      1076372737,
      2902691843,
      1343029408,
      118502401,
      2325271813,
      2416094466,
      1343029408,
      114308097,
      621008133,
      1426434053,
      1342898336,
      106050561,
      4064335120,
      620825648,
      1151117317,
      1426397538,
      2835891813,
      1350369447,
      857220353,
      9589893,
      1347630082,
      621656550,
      2600747629,
      926088712,
      2954035240,
      2869280240,
      2645242,
      424882689,
      3639624371,
      2566914077,
      12255360,
      2835879944,
      9590873,
      4026676993,
      1118305433,
      3890532843,
      654320129,
      3670037,
      3204507629,
      1074660136,
      1073741828,
      1074921800,
      374256,
      4262965381,
      1310734131,
      3183363,
      604928131,
      128693003,
      3119725571,
      864550915,
      131360795,
      489608223,
      280959919,
      410592269,
      4064859155,
      1075053809,
      616587308,
      421201188,
      2483102720,
      2415949824,
      4026531888,
      1117846347,
      460577538,
      415240347,
      2600682052,
      926154247,
      2953134688,
      688111088,
      1890573,
      1102847591,
      35944455,
      1617707836,
      1275422839,
      112594622,
      1621902132,
      3039471,
      3888985616,
      1074660192,
      67100672,
      3342859801,
      4064328008,
      1241854804,
      687888592,
      1355930368,
      3342859785,
      537216880,
      3891872320,
      1074659328,
      112112,
      118816389,
      621158400,
      1242244623,
      1275924,
      1115960072,
      538041348,
      4272243264,
      3186624308,
      1534042,
      788676655,
      148033795,
      1116815410,
      856215795,
      3891015681,
      1074660192,
      427011e4,
      602933012,
      415368731,
      77276032,
      3524936346,
      1225654722,
      1292767058,
      408027282,
      2844753,
      51118106,
      1073889324,
      151586973,
      1075396650,
      1076430941,
      3523625610,
      1078073618,
      1079525395,
      120913572,
      537574704,
      3891872320,
      1074593840,
      16773120,
      4270109968,
      4064282398,
      4160700544,
      543488953,
      4248563714,
      264260373,
      570449944,
      1633307412,
      1650090458,
      1666867930,
      1259496410,
      4064280602,
      840438016,
      1116979970,
      4064334332,
      1242444604,
      4131412691,
      1116959487,
      574609676,
      286716480,
      1242185747,
      1615921371,
      408635657,
      1616453897,
      1616061206,
      121568932,
      3204496656,
      1074003968,
      1073938432,
      1074016260,
      1074659328,
      1073971200,
      1073905664,
      4270175536,
      545261330,
      4131398400,
      79709184,
      1292239514,
      1075970201,
      424231682,
      1611281153,
      3522505480,
      120782501,
      3204496688,
      1074593844,
      439799,
      4262985743,
      276281,
      411407105,
      420027321,
      3523560108,
      1258758848,
      1746600594,
      3489874451,
      4261976833,
      3187095353,
      872480800,
      4238604287,
      3890951423,
      1073938476,
      2961552880,
      1441796,
      4262761217,
      666908469,
      407212803,
      1118569151,
      1259262467,
      1111189531,
      2600718340,
      926285316,
      3186667525,
      1109139059,
      455856392,
      3540337331,
      2566979616,
      4235982847,
      3890747812,
      4160684064,
      4064410741,
      417596160,
      3204507617,
      1073938476,
      2961683952,
      926023191,
      4160721669,
      578878399,
      38937345,
      1328480273,
      1614499375,
      1108568115,
      1756418304,
      1073956909,
      3522642571,
      1614488321,
      859632192,
      1523796522,
      509219611,
      855720339,
      587240195,
      596415233,
      1747733798,
      990397340,
      587219740,
      1613533954,
      1082061376,
      1621909612,
      4026687724,
      2600598265,
      855808514,
      1261722,
      1125327361,
      1614498332,
      1618108530,
      1748050434,
      3522970129,
      588013627,
      1080269314,
      596423154,
      1613447267,
      595615851,
      1276395619,
      2550227115,
      1618239723,
      4190304255,
      873089807,
      4160708723,
      1618278845,
      4189779967,
      474192387,
      1116967681,
      2600850369,
      926023175,
      3186667527,
      1843713,
      3888157186,
      1074597888,
      1074593792,
      65538,
      1074659328,
      1074003976,
      1376255,
      1704181,
      1422840,
      4262985759,
      4026550070,
      503774479,
      383492,
      1194786312,
      3187146792,
      4026540288,
      3115907449,
      2015054606,
      3642114731,
      102441968,
      2693375,
      1664577584,
      4026597424,
      553975205,
      4026531888,
      671154125,
      2674916,
      4268816383,
      3890151429,
      1114449166,
      621144028,
      3204507643,
      1074660192,
      1422704,
      1195310614,
      4242468864,
      3674417152,
      4026662953,
      536935291,
      1195310598,
      3044261232,
      1966101,
      926416410,
      4026569473,
      503643341,
      553704202,
      4026544328,
      3109091643,
      3211298,
      4026662952,
      325863,
      4262107905,
      2111287,
      604945782,
      3891741284,
      2961552880,
      2466316311,
      926285333,
      4026569475,
      503643311,
      637590306,
      4026531889,
      4031772901,
      1625494467,
      1293427696,
      102432810,
      1663245275,
      419371003,
      1079996518,
      839416491,
      2600581531,
      1659069095,
      598077519,
      595615971,
      1113290862,
      2114355,
      4026691691,
      1886320995,
      4261780227,
      2953131829,
      602979824,
      102464041,
      839391480,
      3655615153,
      1490223347,
      165348571,
      3506455192,
      906064046,
      3204507636,
      1074660184,
      374256,
      2961506319,
      926154265,
      2466456192,
      97667870,
      1310613530,
      570425395,
      1880765235,
      4258983937,
      3141009412,
      2466277939,
      4131435283,
      1117746175,
      586209574,
      101882624,
      52103963,
      3741855,
      33616449,
      2466316328,
      4204720130,
      4160684088,
      562035495,
      2583796480,
      446378755,
      3693802,
      1424637962,
      4064346153,
      4160684544,
      1647640161,
      4291489792,
      4262042371,
      2111283,
      3186667525,
      1113859085,
      3204507638,
      1074638848,
      1074660136,
      3039821827,
      118554244,
      536879744,
      1116931218,
      4064334357,
      1208693052,
      1514212890,
      8395920,
      604979457,
      536870925,
      1109475365,
      101896199,
      4064352923,
      1084883456,
      1100694163,
      4272177752,
      3174041392,
      1074659328,
      4263163251,
      2466330429,
      102441968,
      2103492,
      4292016127,
      1242542544,
      2981853331,
      536901713,
      216269284,
      3624157825,
      2600542463,
      926809610,
      474398070,
      1490223347,
      216859869,
      3540206252,
      215679387,
      3656401564,
      3890937904,
      1111498753,
      3204507627,
      1074660192,
      3342794265,
      3000126214,
      1125123072,
      34163205,
      1124614929,
      4262027288,
      4026976062,
      48967,
      1074921728,
      1879097344,
      3037134851,
      657915414,
      4064317953,
      1619079760,
      548030741,
      578246793,
      4026679370,
      3963681480,
      75528,
      1108361233,
      4031762689,
      545984963,
      4026687769,
      1633221297,
      4026671212,
      1637415597,
      1242177744,
      1744832e3,
      553741842,
      1074413762,
      1880695016,
      1650159770,
      4205441026,
      2600559064,
      926350854,
      3204496647,
      1074659328,
      1074921724,
      308535,
      4263182349,
      553662260,
      4160721665,
      4031774655,
      1625494467,
      1885545217,
      4031734563,
      1642271683,
      1661006400,
      3105194147,
      2023443205,
      603961627,
      876356865,
      2600562723,
      926219787,
      3174957096,
      1074660192,
      2962863600,
      2870907652,
      3406074375,
      2015072264,
      2449510662,
      4262826764,
      2467182391,
      1754942316,
      1647489,
      696206225,
      1109055748,
      999608322,
      3766784768,
      721459968,
      3766538496,
      3640666896,
      2600788159,
      4026689560,
      2994993369,
      2466883599,
      4181651459,
      604150535,
      2466975259,
      2040576,
      4064842499,
      2584150784,
      2450341914,
      2466421511,
      2973997837,
      2601228803,
      1113201307,
      2584166739,
      1075462747,
      2600768002,
      1499136165,
      1616143,
      4026766081,
      2600794312,
      425568527,
      3172462,
      4173459459,
      2600608272,
      3490267667,
      481991430,
      3624157850,
      12294408,
      2566985931,
      1557314,
      3561097203,
      2466323619,
      99850753,
      412815259,
      2466578460,
      3574072566,
      10197508,
      595548316,
      872693788,
      145005317,
      641734884,
      1075747586,
      1117559561,
      2634143837,
      3628155564,
      587241985,
      3623895714,
      2583763619,
      2600868052,
      3629793951,
      855743235,
      2583925507,
      1116969728,
      2601111974,
      3511829148,
      2819598608,
      4170117123,
      4064319500,
      1227371244,
      671128336,
      1351340093,
      2601424640,
      926416389,
      2954467328,
      1756085744,
      1616143,
      4026766085,
      488896616,
      2836359404,
      2466316320,
      4167168003,
      110861058,
      2600916398,
      1116937402,
      2567492356,
      415957179,
      3272775941,
      3886219287,
      1118542597,
      595644674,
      1075748354,
      11246084,
      2836355283,
      2466906136,
      4165332995,
      2600907070,
      3523429023,
      2567608840,
      1352204475,
      889272065,
      604039074,
      1485498291,
      3502195354,
      1113269007,
      587589430,
      588113915,
      588310521,
      3204507639,
      1074661376,
      1074659328,
      439792,
      2961637388,
      926350868,
      595628805,
      3099941,
      1613431387,
      931688075,
      3492948736,
      704671690,
      1754978860,
      1617559592,
      2449547777,
      848887818,
      2014482947,
      2449482016,
      571486980,
      4160696328,
      671153905,
      1860426522,
      412839778,
      1614492420,
      2015075075,
      1881895019,
      3997200355,
      872691472,
      4031737827,
      1079185939,
      3963840818,
      3963823880,
      2600806256,
      926350852,
      3186667527,
      1781735938,
      587235354,
      1614487936,
      42552071,
      72576218,
      1125335051,
      5972672,
      1074987730,
      1079200259,
      3890634859,
      1074660192,
      1074921724,
      4228349952,
      1341188397,
      1174712455,
      2449688079,
      4262741534,
      4098832178,
      553677312,
      4026635013,
      4098883580,
      3963843328,
      4043573104,
      4043573312,
      576980356,
      1178607872,
      4292079617,
      1178617385,
      4161662979,
      1178149408,
      4026680896,
      574685055,
      1178617393,
      4286246914,
      1178608160,
      4026702083,
      1177157493,
      4026680896,
      1177157583,
      4026680896,
      572588022,
      1177035008,
      4289982465,
      4031718145,
      4031712e3,
      4043573792,
      4169992616,
      571486227,
      1226196544,
      4284149762,
      1178608129,
      18084109,
      4283756546,
      1178617385,
      4289654786,
      4026680896,
      1179844578,
      781065,
      4026615337,
      4171104117,
      1154686995,
      4055577089,
      4169994111,
      3624869907,
      176222667,
      253817274,
      35713103,
      1178617385,
      4031758120,
      4026665504,
      3889233713,
      1074660136,
      553656864,
      4043589160,
      4026598688,
      1179254642,
      4026680872,
      4043636684,
      4110682568,
      1235516052,
      4026680872,
      1183055617,
      1178617417,
      4290768898,
      251720123,
      2170024640,
      1177044545,
      4259377154,
      153153801,
      3521791441,
      1234781736,
      4276940802,
      4068485120,
      3997204856,
      4031710992,
      4043574016,
      1175978944,
      4043589177,
      2466253536,
      4288671746,
      4043785808,
      4026663200,
      1180303258,
      4026680912,
      671153846,
      4068493017,
      3997204830,
      1233651472,
      4026701824,
      1174929061,
      1179666821,
      4271960066,
      4068492639,
      1163428176,
      2169369216,
      1997597760,
      1176522624,
      4026680889,
      2148007265,
      1199079430,
      1617076357,
      1116315688,
      3900197251,
      4294903859,
      56684804,
      4043589144,
      2466382240,
      4271108098,
      4068485120,
      3997204784,
      4111009552,
      4110711296,
      1177647552,
      4110698056,
      4026694624,
      1180237656,
      18936070,
      4283691010,
      1943074052,
      2567128600,
      4026700545,
      1231617868,
      4026680904,
      4044029573,
      1182926464,
      1231308376,
      4269731842,
      251720122,
      2164912768,
      4068485120,
      906068230,
      2802904128,
      1178158624,
      4246401026,
      2968031245,
      1624890008,
      1489000605,
      1230569471,
      4026701825,
      671153736,
      2163339904,
      118550080,
      1176516098,
      906249785,
      4244959234,
      735963163,
      1613144162,
      1614258291,
      3777257499,
      4294959525,
      1746486843,
      830752296,
      4248236034,
      1176520249,
      4279824386,
      1178158624,
      4243386370,
      3768967204,
      1176567807,
      4241551362,
      1176520249,
      4278906882,
      1178158624,
      4242468866,
      3398983704,
      1233799305,
      1247234374,
      1245661486,
      3785744676,
      1145242968,
      36897586,
      160777561,
      1229063513,
      574898996,
      606675524,
      1163086138,
      598016819,
      4294926513,
      4026680864,
      1176566953,
      4026680889,
      1209662651,
      1614962833,
      4294926419,
      4043777535,
      1177094728,
      4026680864,
      1177156866,
      2550239235,
      4244500482,
      721459971,
      1227084126,
      3204982784,
      4043589201,
      4026663040,
      1176567018,
      4236701698,
      1176520249,
      4274057218,
      3495046655,
      1176520249,
      4273664002,
      3537648897,
      1226130976,
      4237094914,
      1614438441,
      1267918875,
      4294921123,
      1178618127,
      4256952322,
      1174751501,
      4026701826,
      3931176374,
      3579708165,
      1461775424,
      1176520969,
      1719727366,
      4026676744,
      1092222065,
      4294920650,
      2007037188,
      1178093121,
      4255248386,
      3758562821,
      18204,
      18372,
      18572,
      18508,
      101773574,
      1177869081,
      3999282272,
      4070856496,
      3930087660,
      4034936832,
      2600804517,
      926088708,
      3904745479,
      3997208560,
      3869882128,
      671127808,
      1180286744,
      637462431,
      4110739341,
      1179219328,
      1259488808,
      4026681874,
      1176566969,
      4026681617,
      1233845301,
      1242497023,
      1225541160,
      4239847426,
      1179141673,
      4250726402,
      1178682885,
      4026680888,
      755039594,
      671144455,
      3963673093,
      4043724560,
      876610592,
      4031768515,
      3888517328,
      18204,
      18572,
      18372,
      4263030914,
      2466330428,
      3507685251,
      1136653888,
      3641787033,
      1754942217,
      1647489,
      696206225,
      1109055747,
      538169345,
      2600550976,
      926744072,
      1198567426,
      3891732491,
      3891601421,
      1074661376,
      4262769936,
      126076730,
      600888593,
      1746535963,
      1847151375,
      1096041044,
      1084433153,
      3490071065,
      3104459532,
      872362773,
      1616519680,
      121856026,
      1208603915,
      1258930431,
      851701839,
      835190809,
      1615486986,
      536945152,
      4261700314,
      3171993402,
      1074921724,
      1074659852,
      1074661388,
      1074660136,
      3341942299,
      1929377348,
      193012481,
      3490071185,
      239215360,
      3506579984,
      1115834883,
      4262150491,
      1623857,
      3204466544,
      537403391,
      2962339312,
      2432864256,
      926875162,
      2467177099,
      2634193664,
      895248667,
      2600506113,
      1079667035,
      2449875712,
      587240195,
      4031734699,
      2467042243,
      2584124161,
      923331650,
      2466539755,
      3506449152,
      1781260502,
      721457925,
      3771846656,
      3106633963,
      2583796485,
      2600899339,
      3573891859,
      721451115,
      3792490752,
      2466980609,
      4026705935,
      570555747,
      1755028224,
      1248813210,
      2600493274,
      3995101403,
      2600482576,
      721447131,
      3771718400,
      4271566849,
      2045483520,
      2979227793,
      1214718464,
      1623744650,
      10197252,
      2466781387,
      2466722564,
      2601030153,
      1746573577,
      240844883,
      3523232409,
      570482888,
      2651822848,
      2466736731,
      1755028224,
      1247502490,
      2601214170,
      3506449152,
      2024464803,
      9607428,
      4026705935,
      4131454134,
      2600931960,
      412919823,
      4026662945,
      2583821531,
      704682767,
      3784694528,
      704670186,
      3787119360,
      508197033,
      541073,
      4268552193,
      118550080,
      463173802,
      3963748498,
      587413360,
      1672159301,
      4262981633,
      1313164100,
      671088671,
      3474971422,
      3117956884,
      570538451,
      1116800018,
      1117049110,
      1290195220,
      1118005299,
      1769197840,
      604567114,
      3507176099,
      1618608274,
      591423611,
      1761304827,
      1635007494,
      536945217,
      3758121210,
      4131397632,
      4131393912,
      269496,
      2583984555,
      416481435,
      2550438407,
      2036930642,
      406913161,
      1147181063,
      4239063039,
      4132090172,
      578822920,
      1769169267,
      38947623,
      1651008346,
      320073807,
      4031725656,
      1776948052,
      3963830355,
      1705736,
      1107509250,
      4031762689,
      1646924483,
      2600477185,
      1620732059,
      1624918556,
      1620713984,
      1624918550,
      1806330411,
      10162139,
      1672168211,
      2027657984,
      2600628843,
      2600672538,
      2601300291,
      3657771776,
      2567084802,
      1741384283,
      1741908619,
      2566941611,
      1779020443,
      3489677994,
      43770162,
      2601418763,
      926875146,
      3186667537,
      925953632,
      3204507438,
      268435457,
      536870913,
      536870917,
      1073807408,
      1074692096,
      1073807360,
      268435461,
      1789434631,
      1746823257,
      813211,
      1764425759,
      552605723,
      404424192,
      404450280,
      596153098,
      1117324635,
      2601177601,
      704649420,
      444324353,
      587399199,
      3493282332,
      1253888,
      3506449152,
      2600526069,
      2027657472,
      1892365057,
      721447115,
      4131707398,
      195260927,
      3506520715,
      4254003201,
      3963822849,
      771762032,
      4116795,
      906179330,
      2600485790,
      721447131,
      237230639,
      3624020752,
      85664704,
      3283172,
      2105600,
      4229099521,
      124841030,
      4026706191,
      2601122768,
      2466853633,
      856464135,
      3873084167,
      4160684064,
      3104898667,
      721948259,
      3920320,
      1100160602,
      449518049,
      2467102744,
      4267636735,
      2601367832,
      721948251,
      251318706,
      1096434259,
      3999328175,
      3159856,
      2601052120,
      721446939,
      3201613,
      4266326015,
      671128330,
      553898061,
      1764368387,
      1076980075,
      1107695827,
      3767717888,
      3640672946,
      431677583,
      1116967434,
      3767195648,
      3640672918,
      2600525959,
      721447131,
      3999324983,
      3422e3,
      721459979,
      2600718515,
      1764405619,
      416442779,
      3624485526,
      2015075075,
      412811419,
      1117428234,
      4031763202,
      2467046309,
      722472483,
      599840770,
      417596699,
      4072195,
      3294110,
      2819555361,
      4215926786,
      1109336835,
      3885027584,
      16458241,
      1083851346,
      1133533600,
      1772808070,
      412838187,
      9599466,
      418781339,
      1119152047,
      4064465095,
      2600468992,
      2149214747,
      3963686819,
      3225456,
      722472499,
      599840770,
      418448667,
      570622011,
      1133720323,
      2097178,
      4026635021,
      2601384834,
      124841027,
      2600593324,
      3659410176,
      3865641011,
      508786986,
      3626248967,
      1672160002,
      2567207147,
      415957147,
      9017605,
      1482250336,
      3508028040,
      822188293,
      1116377349,
      2600589556,
      923856416,
      2583776031,
      1647001683,
      2600593076,
      3963787782,
      2600875784,
      1259999193,
      4026597384,
      1078197433,
      4031768561,
      3891139523,
      2148205019,
      860942912,
      1489717524,
      3963691383,
      2550150968,
      3114825792,
      2432778329,
      1855691522,
      2600645027,
      1876636420,
      3675204352,
      1763416832,
      3658164992,
      73729,
      4237750273,
      2500038657,
      3853385749,
      331608143,
      3890713345,
      331608143,
      2634257158,
      3204507635,
      2781062595,
      1074659328,
      16431776,
      308720,
      4263030919,
      2466592565,
      2466277955,
      406432e4,
      1184121820,
      408896611,
      1778619139,
      1761317633,
      3506449152,
      1302664,
      408761152,
      2466408682,
      3009047299,
      1793682170,
      3491840650,
      1116349953,
      637590528,
      1813158400,
      3509338778,
      2583765792,
      2148728864,
      4160723202,
      1781267805,
      3660524288,
      3506449920,
      4064338024,
      2583708636,
      595613909,
      418186587,
      2583765824,
      2148737024,
      3762840098,
      1802005374,
      3654894214,
      3889899009,
      1121776192,
      1485478144,
      3489940115,
      3105061419,
      721451579,
      637653322,
      4064337932,
      2566931164,
      1116952714,
      2049691654,
      771799331,
      2050740276,
      3509660416,
      2124323,
      1646402714,
      2567119392,
      4160716890,
      1780743457,
      1646476034,
      721447483,
      4064336428,
      2566931420,
      1489726242,
      1117398272,
      3105804548,
      1812800384,
      418186587,
      1151136320,
      2267395,
      4026636290,
      3963943574,
      591398768,
      2583764993,
      4064313427,
      1242116920,
      2600816853,
      926285320,
      3186667527,
      2583765792,
      2148728864,
      4160723202,
      1781267697,
      3670223616,
      3885704448,
      1074659328,
      119078533,
      1258496640,
      1612317330,
      121175717,
      3204466544,
      1073946668,
      119209605,
      1258496704,
      1612317330,
      121306789,
      3204466544,
      1073950764,
      4263163155,
      1275803450,
      2466343200,
      602976600,
      415237659,
      4215339006,
      1629692672,
      2015507507,
      1125331716,
      4001591331,
      2600535827,
      926613002,
      3204496659,
      1074660136,
      2961683952,
      1441804,
      4263219971,
      2466592563,
      1754942274,
      1647490,
      696206225,
      1109055748,
      538169346,
      3764011584,
      1108888381,
      3765686272,
      261817731,
      721457922,
      3765293312,
      788663303,
      3765033216,
      102441968,
      3217635,
      2466316312,
      4197117953,
      537180424,
      2156516,
      4162648063,
      510656517,
      4160690432,
      1116076055,
      570872307,
      1112752186,
      2600616282,
      5978881,
      595597522,
      1083376859,
      3507301887,
      1750223398,
      110235282,
      721437587,
      3115831775,
      86262580,
      3491965952,
      3888062475,
      3688246528,
      845279808,
      1552566558,
      3671081621,
      845738560,
      409796845,
      839145641,
      1074419882,
      788654050,
      1127534880,
      738243300,
      3330534,
      2550241539,
      4262131710,
      2600804352,
      926154251,
      3186667527,
      859632192,
      3230222,
      578837203,
      1113210899,
      578830675,
      38945371,
      2550219546,
      4160627672,
      3890740753,
      2566979634,
      4026636291,
      3890346521,
      3884130309,
      1074661376,
      4294507774,
      1074660192,
      1074659328,
      3342396953,
      209716480,
      404441861,
      772871,
      1075462929,
      1125138440,
      3342396937,
      18288,
      1075036160,
      2963125744,
      2416574484,
      2466550023,
      926547477,
      2600768274,
      10297600,
      2097194,
      4185976833,
      124841029,
      721525511,
      536924421,
      4261780242,
      2954704697,
      2600975856,
      1116969506,
      2601179381,
      1784244251,
      326694464,
      2466584779,
      395833423,
      4031734247,
      2233296,
      2601149027,
      1746612752,
      3407950632,
      2601173537,
      10184923,
      2600952227,
      4031737891,
      570434454,
      2600756003,
      276624960,
      722887394,
      1477169447,
      855585347,
      1117106845,
      2478539,
      894700570,
      621772842,
      755056661,
      6148363,
      266012781,
      1914916877,
      50393671,
      4064362522,
      1117389568,
      537055489,
      4031766572,
      1646465987,
      1625529093,
      303296591,
      3963775587,
      536950616,
      2600789930,
      3489671952,
      1476976740,
      205183,
      722092043,
      3885944832,
      3000176130,
      704688722,
      2284036,
      842802433,
      1074491413,
      4173131777,
      704754306,
      722524633,
      2283735,
      842904192,
      805400595,
      10165315,
      416520709,
      587240200,
      2600964873,
      3523232408,
      2416107582,
      2567412231,
      2583829523,
      3519038090,
      661711939,
      722901764,
      1793315078,
      2601171235,
      1771792411,
      3686017792,
      3659673344,
      119209608,
      2584311971,
      3523232403,
      2600789931,
      3489671958,
      1793122832,
      3963710241,
      4031711080,
      449389462,
      1100553803,
      1100488259,
      2999556874,
      4026624027,
      1771764285,
      1079200615,
      119598147,
      4272447975,
      570427194,
      3963775523,
      3884791664,
      119598592,
      2466389059,
      8493829,
      2466977883,
      487221275,
      2600833795,
      2600999066,
      661711939,
      4026636291,
      2994993239,
      2466288401,
      3506449152,
      545253290,
      1073978115,
      3506455171,
      726132644,
      2600522e3,
      3489671938,
      2600724325,
      721489435,
      1885589762,
      1889757203,
      2583862016,
      412826369,
      3758854921,
      3507759947,
      990026496,
      3640666887,
      2600658769,
      2600497379,
      1898134273,
      2584255232,
      10197009,
      2466781395,
      2600613889,
      415281792,
      722069365,
      3766210560,
      723622656,
      3879391232,
      236690179,
      721523462,
      1181471208,
      2819848731,
      856715619,
      1181446563,
      2600827421,
      425525421,
      4168282114,
      2695744,
      4026640403,
      2836725756,
      4026705939,
      541849637,
      4272748543,
      541822977,
      4272486399,
      2600543752,
      169582337,
      167986079,
      2416133016,
      3963853571,
      2600892272,
      3493413407,
      2466971955,
      1712896,
      139565067,
      1209997321,
      1510539337,
      411084820,
      168654912,
      1111825216,
      1185694021,
      2819761416,
      1551898944,
      440513225,
      1094795848,
      1073825376,
      838998107,
      3655543327,
      3963691296,
      2584094576,
      1085446401,
      553664522,
      393276482,
      307556431,
      957349913,
      1094795848,
      4026597384,
      1078131069,
      1561860,
      3963757072,
      3884136304,
      906074883,
      142542939,
      772576003,
      4031762872,
      3891533719,
      2781062575,
      1075019776,
      3489672008,
      2600722669,
      3345950,
      1099112024,
      855710107,
      2550141019,
      1115894530,
      3870478336,
      1667459091,
      3506449920,
      2600789838,
      3489671958,
      2600855209,
      408629512,
      2600833807,
      2466339419,
      2291833608,
      597094479,
      588791898,
      2450408307,
      1116969473,
      3868646400,
      860942912,
      1490111105,
      3674220800,
      587260088,
      2450325530,
      630648911,
      2601358086,
      855742991,
      7574285,
      2450283218,
      839162376,
      1249401555,
      2601292560,
      412811419,
      1755015194,
      3573564179,
      2601313909,
      3963787792,
      2550937456,
      4261345279,
      2551222281,
      4261083135,
      3963656969,
      2601072496,
      3492752128,
      3138099974,
      4206008841,
      4056085122,
      857211424,
      991445875,
      2449873106,
      4034984624,
      2159040,
      630648911,
      1078270144,
      1131619096,
      1117428225,
      2601114910,
      3558539803,
      2584477731,
      2149200720,
      303559232,
      3759374426,
      3963984646,
      4031723368,
      451617686,
      1100160602,
      3963757057,
      3890427760,
      3963853577,
      588777328,
      2583774067,
      3705881242,
      771767809,
      3885944832,
      3963984646,
      4031723368,
      2567840662,
      1079591005,
      2600573446,
      1099514537,
      1098924691,
      1111507529,
      4173131777,
      3657443328,
      2483731,
      2284533072,
      2600581523,
      3641655955,
      202961472,
      4220730113,
      2584737532,
      4791409,
      1180850825,
      446382962,
      844234786,
      2148761641,
      120647264,
      2600673816,
      236688131,
      587219802,
      2566979608,
      1096303249,
      124841027,
      2583796481,
      2601411299,
      2601476899,
      3963848731,
      2601199472,
      1746639373,
      3963817499,
      1793271664,
      3963775778,
      2600548200,
      2601411299,
      3866583843,
      578246867,
      928574530,
      2567235569,
      3489671446,
      721675886,
      2600521990,
      3489671938,
      1746134471,
      3865404451,
      3507563332,
      990092032,
      3640666881,
      1746134461,
      1688443392,
      1755028235,
      587228259,
      3506514436,
      1759222539,
      3864093923,
      3506842373,
      721591040,
      3853176832,
      1675847699,
      721872456,
      3863334912,
      2600673795,
      240844891,
      2583708499,
      1116943105,
      3852128256,
      989960962,
      3862393315,
      2583962384,
      661711939,
      3204507134,
      1074659328,
      1075003392,
      2963781104,
      1441797,
      2433024028,
      926088731,
      2466867847,
      4160684088,
      553711897,
      2600804865,
      419379201,
      1781205248,
      1613185031,
      2149230602,
      1629578913,
      4026544663,
      588840609,
      124841027,
      146184965,
      587270298,
      2467185243,
      414608107,
      2450232586,
      1117653147,
      2021632,
      2517377792,
      2601161476,
      2466671195,
      4131428870,
      1184109432,
      2466464867,
      2097850634,
      1117420875,
      587256067,
      1749779083,
      1758093515,
      412843275,
      1116956938,
      2584399956,
      1792043083,
      449185920,
      3507307160,
      1781211650,
      587235354,
      1629709987,
      2466521856,
      4262173449,
      2550413106,
      3186667559,
      3555672752,
      564165960,
      1116609033,
      974080,
      3709545984,
      8427779,
      1787893768,
      705695242,
      583063554,
      411632914,
      3707776640,
      10167936,
      3801271,
      4026538185,
      3964141136,
      2584414064,
      429042442,
      2103087627,
      1968839058,
      2852821262,
      687897875,
      2102581816,
      2449971462,
      576647744,
      9574554,
      654383242,
      1316299008,
      1117296647,
      2852837389,
      1750186801,
      1117350035,
      3885748736,
      721459972,
      570740916,
      2149214763,
      3389122482,
      475547268,
      1169470144,
      2970210577,
      1964222986,
      2100407818,
      3115416951,
      2104633089,
      3542565527,
      721447219,
      3885357824,
      855735603,
      253982,
      3889365049,
      3889591571,
      10197251,
      1482377820,
      3504685715,
      2600724358,
      12524159,
      3801225,
      408485912,
      4261015552,
      124841031,
      2104720690,
      1970477723,
      412838131,
      587227379,
      3881530675,
      2550373123,
      408617145,
      1746426945,
      4253478912,
      671134336,
      3882209536,
      3512740351,
      1116216953,
      3881816064,
      1754875975,
      1115787779,
      3881422848,
      201585216,
      1750615649,
      1074468803,
      1764759579,
      671092891,
      1760614989,
      2819252528,
      3645588122,
      2466493147,
      1963170563,
      721447403,
      4064336460,
      2466255744,
      3750763,
      2853190655,
      4160727050,
      671153175,
      571461730,
      2467994373,
      2283514661,
      704725018,
      2016006146,
      3512150272,
      827388480,
      1480673325,
      2982701344,
      671115872,
      687919438,
      1780603397,
      3657574656,
      687905047,
      704764486,
      554160396,
      169572522,
      1116946443,
      2347014,
      2283483992,
      1074465307,
      3493282458,
      2171400,
      488663595,
      832339994,
      2853184278,
      406839340,
      721479523,
      3875393969,
      447899718,
      1761745107,
      1116954691,
      3874869934,
      595653184,
      2466250809,
      588294672,
      4224514047,
      3500681216,
      1764454050,
      1877127498,
      721467794,
      1873009157,
      3657575168,
      721459991,
      588306954,
      555545152,
      1781137440,
      2148735073,
      2853187676,
      4254003200,
      3870368513,
      4294958803,
      2870097273,
      1074659328,
      308720,
      2961506317,
      926219801,
      13258284,
      2466322834,
      1783064659,
      266012059,
      553027,
      4160655874,
      587266241,
      3674292888,
      428015808,
      4064318211,
      1243820888,
      1456714349,
      1118511104,
      1759564033,
      4026535872,
      4131454159,
      4068216,
      2902614560,
      419378752,
      1630741248,
      2985519147,
      1746608768,
      81331538,
      215679387,
      164180737,
      442172187,
      1138301066,
      1074468809,
      1654810849,
      687891171,
      416471556,
      89858952,
      3624288922,
      4064346163,
      553648640,
      4160684064,
      1780743725,
      479868164,
      4064305698,
      414597788,
      3520283326,
      1646476034,
      4262042369,
      2953131828,
      3204496880,
      1074660200,
      1074659328,
      2961683952,
      2432892935,
      4262760962,
      2466592567,
      603979779,
      868784642,
      1261137946,
      1117878297,
      605150210,
      3762635364,
      1260920838,
      418775270,
      1075341427,
      3494062082,
      1075472434,
      3855680,
      1746219716,
      1084367361,
      3493413397,
      2973407746,
      851968058,
      4064311445,
      1084891648,
      3509535251,
      671350821,
      2583941383,
      3509135872,
      253560411,
      3691004585,
      2097189,
      4164089854,
      671125505,
      1242684184,
      412811459,
      1759209626,
      3575070739,
      2701256,
      4160684088,
      553975631,
      4160684088,
      1118632311,
      587321602,
      3758243928,
      85682291,
      3107509497,
      4261714693,
      2111287,
      3186667527,
      3886691329,
      3891633153,
      1074660192,
      1074660200,
      4262966547,
      2466330421,
      2359512082,
      2983403520,
      1580514,
      4026564561,
      3114335443,
      570556451,
      1880765235,
      2015050498,
      3624086399,
      810033419,
      4240896e3,
      856162339,
      2970845147,
      4160561152,
      587267259,
      4001587811,
      2600535827,
      926285319,
      3204496662,
      1074660136,
      374256,
      2961768460,
      926809625,
      4160656131,
      4001627831,
      1784874768,
      3674221312,
      2028724447,
      3963779938,
      2504560,
      2285057624,
      257033562,
      556841250,
      722485259,
      3771781376,
      236546403,
      3506645264,
      1814111104,
      442172763,
      3103878241,
      1826710627,
      704756065,
      2150436,
      1818305032,
      4026544200,
      587791388,
      124841027,
      1696801536,
      2285052423,
      169572521,
      1116815386,
      570871831,
      3507765779,
      4026540233,
      671153448,
      3769227776,
      3103858704,
      4160559104,
      2600729699,
      926809609,
      3186667529,
      602957027,
      1688405531,
      570550238,
      1313753933,
      4003684378,
      1784874800,
      923856448,
      290779215,
      1790069578,
      1079667232,
      3963699265,
      4003669792,
      543950641,
      4243910656,
      1801912322,
      3964103456,
      4031711080,
      466166166,
      1102650959,
      1102585415,
      4026577609,
      561511737,
      1081698999,
      4031736487,
      1180900371,
      3964092511,
      3964081928,
      1261901680,
      1079196421,
      119598147,
      120778403,
      33616452,
      2149214763,
      2065825843,
      1880765235,
      570818595,
      2283483992,
      1108544027,
      3993030657,
      1760233248,
      923856448,
      721447603,
      2284045,
      2282893908,
      2973924131,
      1651666274,
      3509857024,
      4280481791,
      3489671168,
      2065950615,
      3509332736,
      4180998143,
      542450177,
      4026561970,
      671153326,
      1826871850,
      721555227,
      1260048643,
      1637435674,
      570490899,
      930147394,
      570452142,
      2835611696,
      4240306176,
      3963822852,
      587204464,
      4003684467,
      537134899,
      2036952163,
      2466338344,
      2466278691,
      1826778275,
      4203280381,
      587261881,
      1722635,
      4160552984,
      3889036263,
      120647264,
      537192412,
      3881452096,
      3891994636,
      1074661376,
      1074660136,
      2781062580,
      1074135040,
      2899181775,
      16777215,
      2961552880,
      4262825985,
      2466461499,
      1277848587,
      3657575168,
      704643738,
      2550255945,
      1795581965,
      1118731018,
      637587460,
      2973393190,
      3762234636,
      1766502690,
      429025742,
      1646408196,
      3110803803,
      4160722945,
      392925,
      1646469888,
      4282578941,
      4261780227,
      2635579,
      3186667525,
      219546906,
      1770896194,
      320563914,
      187505325,
      839647282,
      3658164992,
      1073803840,
      1209014299,
      403832978,
      1611669504,
      772027905,
      3889811952,
      1073803840,
      1116012591,
      515328,
      1125647416,
      1208436356,
      403832978,
      468534880,
      433807376,
      621471722,
      3888726637,
      3891995920,
      1074660136,
      1074593796,
      308720,
      4262899847,
      2466592568,
      89858944,
      4064305795,
      1250308924,
      570448595,
      253429019,
      4064391443,
      1083834880,
      537348994,
      1659013467,
      4227067904,
      1073944512,
      52114177,
      2331394,
      2014982972,
      3624151679,
      1880760848,
      855896640,
      2032173219,
      4160584033,
      1785068295,
      844689984,
      859832363,
      1265799937,
      1453006848,
      3657511681,
      264268e3,
      4200656896,
      33616449,
      553673248,
      2600534048,
      4225824767,
      2416115719,
      331608143,
      844165696,
      1485457766,
      3675335168,
      2567072546,
      3490529937,
      916193326,
      704669938,
      2805841,
      2014458584,
      2142498,
      4160657665,
      1781792001,
      3675597568,
      4064373283,
      855769600,
      4064305699,
      2114524,
      418093314,
      4223072255,
      3103784967,
      1780719363,
      989995356,
      1646460960,
      4284282878,
      2566979616,
      4242864126,
      3506450176,
      2154618,
      4160657665,
      2882043,
      1759130524,
      1780134162,
      3659082240,
      704669922,
      1831524886,
      3491834368,
      1229155371,
      1095975514,
      844821056,
      1418410755,
      2566979616,
      4278515711,
      1245669923,
      4064313370,
      587150170,
      1422543162,
      4261845765,
      2953262904,
      1831517680,
      3501402624,
      2566979616,
      4239456254,
      3886902891,
      721447451,
      4031765225,
      1311974309,
      1642266679,
      2449618696,
      2583853107,
      3655221907,
      245065787,
      3009626523,
      553710144,
      1752922274,
      1108033681,
      570872101,
      721567763,
      2150433,
      4160723202,
      553974997,
      4160618528,
      1831599869,
      2981335043,
      2550313424,
      4255053821,
      4064326208,
      1243296602,
      1422956801,
      2136835,
      1780678746,
      1646478099,
      4273272831,
      1243030272,
      1780704555,
      2600632346,
      855717640,
      3888485122,
      537413227,
      3890501144,
      842792994,
      989952019,
      1880339035,
      3691522816,
      899420635,
      2125843,
      1626315009,
      4185192446,
      2032396184,
      2992323329,
      721449251,
      3877034752,
      1898128131,
      5994851,
      3876614499,
      1074659328,
      1075019936,
      4294934528,
      1074660192,
      2961815024,
      1310733,
      4262825987,
      1062712,
      818422016,
      4026569479,
      2600729199,
      1330399819,
      721754267,
      2017188108,
      3508742912,
      1263102073,
      110235274,
      1613447955,
      538009705,
      3759424064,
      33616452,
      2449555610,
      2971826234,
      3507694337,
      50393672,
      1752929025,
      244927038,
      1124730505,
      2583807244,
      1109008639,
      2600980711,
      926481925,
      3186667529,
      2466325248,
      587202598,
      574633668,
      2105649,
      4160577587,
      671153339,
      570547229,
      1114144,
      4238407679,
      3658491904,
      578813984,
      818432813,
      2021879001,
      1083834962,
      3493478929,
      553722368,
      4160684064,
      671153295,
      1244126013,
      412811459,
      3306343186,
      2017191887,
      488777472,
      2600768260,
      3722068667,
      16468257,
      553719899,
      1746616505,
      2566997644,
      3489874457,
      1748059744,
      1613841153,
      1122307,
      1073940955,
      412614811,
      2416284418,
      1117362949,
      2600653059,
      416429825,
      1745414111,
      1117297411,
      1180946691,
      1125673008,
      822370352,
      553773038,
      1887649867,
      2097162,
      4233295871,
      3670157312,
      570484666,
      1114144,
      4232771583,
      3669633024,
      3204507535,
      460587178,
      1074660192,
      67100672,
      1074921724,
      1074660200,
      1074660204,
      308720,
      4263161989,
      1787180856,
      1791202051,
      429723255,
      1100160602,
      241900269,
      587240192,
      241931009,
      3506717343,
      990380091,
      1096434266,
      3183105,
      4217174014,
      3492161536,
      4160618536,
      671152983,
      1118752801,
      537581826,
      3759620672,
      1117756160,
      1785057785,
      910164014,
      598077519,
      1642274817,
      4170641408,
      956572668,
      1879794208,
      3342368,
      1793204480,
      4195678207,
      940685680,
      4262107907,
      2953131832,
      1118748144,
      2600523997,
      3520742047,
      721459969,
      3889615325,
      2979228971,
      899425024,
      596664555,
      3238562,
      89849888,
      3523560090,
      4252170239,
      1241803299,
      3890184218,
      4234999807,
      538044408,
      3204507584,
      4294934528,
      898359,
      1194720794,
      2466325248,
      314830927,
      285274688,
      4160596737,
      2583820379,
      704643075,
      3997227529,
      578823952,
      413730130,
      4064299011,
      4160557568,
      4262132182,
      3174975285,
      66304,
      898419,
      4262723606,
      587220798,
      4031746817,
      2868978341,
      4160553009,
      2583820347,
      537133059,
      3657968128,
      655420992,
      89268864,
      1208162473,
      4160553010,
      4261738934,
      3178645310,
      131840,
      118550153,
      13191688,
      184637520,
      1125188354,
      1073809664,
      1124605964,
      3522955785,
      251660032,
      120647337,
      18288,
      1075052036,
      3342269977,
      3523217920,
      4262048448,
      1198573366,
      939769776,
      1198576381,
      3342401049,
      1225044264,
      62018,
      570431552,
      4262027274,
      1198573368,
      1074660188,
      4270178272,
      1183057692,
      3641326083,
      50391633,
      3506833307,
      3204454418,
      3221801224,
      3556459152,
      839064082,
      973197315,
      1417895051,
      1180750331,
      121437861,
      1175078768,
      3220185344,
      118554246,
      973293188,
      126081291,
      4031762697,
      1129919233,
      3204454418,
      453310528,
      3556459152,
      839064082,
      973197314,
      3522974849,
      4272309856,
      1198524208,
      4263165936,
      1174652720,
      1142599962,
      1116782594,
      448844796,
      3341876746,
      3219146608,
      3342532121,
      1174648080,
      1142599970,
      3222325520,
      3556459152,
      4262009536,
      3171993402,
      374128,
      4262789134,
      4160571194,
      3105422797,
      4261748736,
      3178252090,
      3506056704,
      427179521,
      3639952053,
      4160553008,
      671153599,
      536989936,
      237846645,
      3891020712,
      505336,
      1195310613,
      1725493828,
      428745984,
      1567752233,
      825229368,
      4160566529,
      755957241,
      4261794294,
      3187164990,
      439800,
      1310735,
      118685321,
      508651730,
      553730442,
      661711937,
      2752669,
      4160684065,
      3964010416,
      2015692656,
      11337784,
      1759576106,
      4289198079,
      124841029,
      4272513271,
      3187148594,
      823001545,
      1104749319,
      3210147839,
      308528,
      897157,
      926219800,
      139532,
      2466293761,
      4197906429,
      587315592,
      2583773355,
      1125785868,
      2583859713,
      1125820417,
      2583925250,
      578831123,
      1126302290,
      4160590595,
      2600532515,
      926219784,
      3174084613,
      2961552880,
      851975,
      2466316310,
      1194851862,
      553722624,
      202609411,
      541593,
      4174311424,
      174851,
      3670057,
      4279564284,
      721459971,
      3997227526,
      3290896,
      2600534057,
      4175755261,
      1194851846,
      3186667525,
      308592,
      1732115992,
      4258068477,
      2142480,
      4233820159,
      1732115976,
      3044261232,
      4263051286,
      587220796,
      4031746817,
      9249445,
      2730753,
      4276942844,
      721459969,
      3997227525,
      3290896,
      4160555177,
      4262066785,
      3178645308,
      898359,
      1195245078,
      2466325248,
      581300303,
      2868977928,
      4275369980,
      105217,
      3657837312,
      923856448,
      2630272,
      4160685458,
      4261870919,
      3174975293,
      4263163152,
      3060942649,
      596308047,
      4287952895,
      4262114914,
      3171960633,
      587211520,
      3044272012,
      4263182358,
      587220795,
      4031746817,
      9249445,
      2730753,
      4272617468,
      721459969,
      3332611,
      4160555177,
      4262197659,
      3178645307,
      3037052816,
      389344793,
      4161138688,
      1079032836,
      389344777,
      3213933828,
      3994793279,
      541611837,
      4247582718,
      541606852,
      4247320574,
      3963896768,
      3154249584,
      22168522,
      1086865489,
      283242575,
      304017487,
      5427712,
      1087117952,
      33608192,
      118550048,
      1463680523,
      3040001342,
      3342790171,
      1619272707,
      1745709315,
      1627734037,
      1006747912,
      2550191607,
      143137289,
      3993714768,
      3174221630,
      3342073364,
      3758235648,
      3342073364,
      4140179484,
      142635263,
      3210748675,
      1945695811,
      990401731,
      4261729020,
      1198573363,
      3342269973,
      4031755532,
      1082266142,
      138625800,
      283242575,
      444596425,
      1079525512,
      118550048,
      3342269957,
      3051404556,
      587247755,
      1653819936,
      1210140960,
      3996147848,
      3610507024,
      2466353920,
      729344,
      2617253890,
      1621111553,
      1621488196,
      4131872992,
      1629511681,
      1621106691,
      855787543,
      819749088,
      536961312,
      1209360544,
      1625305860,
      856705044,
      1621188896,
      1625377043,
      1895823042,
      1629500192,
      864035077,
      2466472033,
      588269583,
      813761,
      2483175452,
      3491709465,
      1656965900,
      4235851772,
      2466335499,
      2466269963,
      3204507592,
      1074660136,
      1074135040,
      2899181569,
      1074659877,
      268435461,
      536870881,
      536870917,
      1074790400,
      1526595600,
      3758157264,
      3758157200,
      1755007855,
      859224395,
      2550267921,
      989970689,
      588042748,
      990803283,
      570516243,
      1265189458,
      1616535578,
      1265191528,
      1612336233,
      1657705,
      1746624538,
      1265133579,
      1938182,
      1680221697,
      4064373799,
      1613308167,
      926114599,
      1671504383,
      1621189345,
      806617120,
      1486955192,
      3522963712,
      3490332417,
      822656896,
      1617610764,
      956457067,
      1756025338,
      911565026,
      1625417704,
      1130783457,
      889736278,
      3289369871,
      1144376591,
      4145081904,
      3557086730,
      125889601,
      662826051,
      4001414976,
      536872725,
      534702224,
      587723329,
      1611372806,
      2567119799,
      393276483,
      3963833161,
      4003485552,
      2617313077,
      553765903,
      124841025,
      1637937732,
      930147393,
      121040544,
      3406011136,
      33617472,
      124841026,
      3963757061,
      1262360432,
      1755007542,
      3963764755,
      1261844336,
      1750803457,
      930147396,
      331608143,
      571273792,
      1211648311,
      839143563,
      989417611,
      989798656,
      4254136319,
      3963822872,
      1311967088,
      3296051,
      3255028483,
      4160561156,
      3963944893,
      1294993264,
      1827283203,
      1311741447,
      537600768,
      1075988148,
      1181106761,
      855922934,
      461389862,
      723523977,
      250359,
      990397006,
      930147398,
      4064297929,
      264965128,
      553685761,
      264652387,
      1095647875,
      3184897,
      4275238911,
      75383,
      810611264,
      1081166615,
      1827229721,
      1075927064,
      1065030,
      4274321407,
      1728638016,
      1735453760,
      101862166,
      4003487770,
      1259669303,
      3963775065,
      1226053488,
      1611276528,
      3204505638,
      1074626560,
      1073807532,
      33685504,
      1073881088,
      1074725120,
      1073885184,
      1074757632,
      1074660136,
      4181007144,
      1073872896,
      1074659328,
      1074660152,
      1074660344,
      1074987008,
      1074921724,
      1075036416,
      1073848324,
      1073840128,
      1073852420,
      4265736191,
      1249911552,
      4026571008,
      4003528063,
      4001367865,
      550569752,
      4160703356,
      1769012,
      839424256,
      4252168192,
      121237152,
      1067640,
      816344683,
      3506586147,
      1109616643,
      4064333829,
      1232347916,
      3999291595,
      587282224,
      1718308466,
      1124794417,
      4003487747,
      4064479034,
      541065984,
      1841363,
      881607432,
      1616928800,
      1625317536,
      864559136,
      1612202760,
      194734995,
      1670501116,
      194734995,
      4003517180,
      1264846651,
      4064280602,
      851448064,
      1117438722,
      1214370300,
      4235130876,
      1723232,
      285274688,
      3271701016,
      3522970266,
      1247617792,
      4131414931,
      539378432,
      4160717459,
      671153634,
      1264179714,
      2190706971,
      121433760,
      4131398528,
      1247163896,
      89869398,
      1746100243,
      2760960,
      4160684064,
      3964009635,
      2099056,
      3209705552,
      634397440,
      856265475,
      103650049,
      4160692247,
      553778251,
      2550294699,
      1074400986,
      2449610882,
      2583891803,
      416497675,
      2600571651,
      2466331393,
      3521850112,
      855939587,
      1100694163,
      2466660955,
      588313152,
      1489717558,
      923856416,
      3677104896,
      871228,
      1750820890,
      2466615812,
      861598272,
      1388978943,
      855808513,
      1211453642,
      4160592128,
      4031773369,
      569385893,
      2600558819,
      1885537801,
      408644907,
      4131480355,
      2158166784,
      588051008,
      704665834,
      3764116224,
      875055915,
      3288582915,
      655420992,
      4160702502,
      587266873,
      721722115,
      3773683968,
      4160692402,
      458092,
      4160692371,
      3963682152,
      3499784,
      1107705861,
      4031762689,
      264246723,
      267780160,
      1124506374,
      3963757056,
      4064294768,
      1242440464,
      570448083,
      1116967426,
      1243011593,
      1126066515,
      2466408851,
      127615987,
      4031762689,
      754984357,
      3771456256,
      3144218620,
      3892045820,
      1074790608,
      1074626580,
      1074790400,
      1074659328,
      1526595584,
      1073979396,
      8390336,
      1074016260,
      1074660136,
      1075019936,
      1073885184,
      1343226888,
      1074660184,
      1074660160,
      1074626560,
      4160626763,
      50592337,
      1264375074,
      1792671797,
      55791195,
      587322649,
      1126899969,
      3490398730,
      1247305779,
      2617613060,
      1616142355,
      861532736,
      1230316034,
      3884995786,
      1611876948,
      257622851,
      855722067,
      4160701272,
      587332487,
      1613972267,
      721722114,
      4064336357,
      1246438160,
      3999291603,
      539899696,
      4243453951,
      3657443328,
      537911397,
      4243060735,
      3674220544,
      1262936156,
      2342152729,
      5802971,
      545296386,
      92284417,
      3540468353,
      1296105560,
      1118312456,
      1116264450,
      1111900544,
      620822544,
      201585216,
      1076380440,
      1180696581,
      1124417544,
      4131437333,
      416316671,
      3541910916,
      620822576,
      1110327336,
      1084936472,
      140201267,
      2634029394,
      1621622939,
      416499761,
      876776,
      3393249281,
      1117439296,
      2600522747,
      1624780804,
      1210882818,
      1659069089,
      4201183231,
      4160692301,
      671153312,
      3878214144,
      120647264,
      926809620,
      4160525065,
      4160552851,
      4160552783,
      2359281,
      859578880,
      1880752160,
      4169070591,
      4261714697,
      3876730685,
      120647264,
      3997231072,
      3891988240,
      4160692340,
      587332734,
      2584084485,
      661711939,
      3877512704,
      1276463892,
      1226139803,
      1259713379,
      123431067,
      1797509416,
      3303435,
      2600608001,
      268628544,
      4224382972,
      3204505636,
      1074790400,
      1074802732,
      1074660184,
      1074659328,
      1074798636,
      65e4,
      1075019936,
      537403391,
      1075019776,
      536870913,
      1343226888,
      1074626560,
      1073807360,
      1074661376,
      1073840128,
      1745578786,
      3520342528,
      3570534363,
      1462824544,
      4064354944,
      1266417920,
      1612317778,
      538988634,
      3209692672,
      43721600,
      545481571,
      4160711523,
      1249311788,
      1232477701,
      3771587328,
      2317044597,
      209716376,
      4131414224,
      68886688,
      404426651,
      1611875083,
      721446995,
      4064860924,
      4160487424,
      553777807,
      3674221824,
      621273272,
      2312850281,
      1074858970,
      173671896,
      822151963,
      1076497856,
      1298481195,
      52102162,
      1613316890,
      1625972904,
      1617568256,
      400255019,
      475676691,
      3522767870,
      570499840,
      16840256,
      857760547,
      1264280547,
      1662656672,
      1688298458,
      555247129,
      88099672,
      1666802137,
      1662673306,
      4200265724,
      4160626777,
      33618191,
      578868483,
      101862226,
      2600689690,
      3624610564,
      4270651388,
      4281268220,
      536879366,
      4210227196,
      1212948736,
      4216780799,
      67170881,
      2236672,
      4160702537,
      3963943573,
      1263011696,
      604019207,
      3271805443,
      553621761,
      4196595711,
      327713,
      4160692479,
      3963681309,
      2600556400,
      10177088,
      1612519579,
      1076586523,
      1113201499,
      417612115,
      855743233,
      725652225,
      4001944036,
      2600535836,
      1198582851,
      4160692402,
      261014,
      4160692371,
      129938,
      4160692340,
      2583952270,
      3627493892,
      1079200304,
      3963764810,
      587282208,
      1278122496,
      1261330579,
      2600886483,
      4160712867,
      4160748465,
      112458675,
      541643787,
      4171823102,
      3576498048,
      2308655899,
      98276098,
      588305665,
      2600616734,
      1881370726,
      4064551168,
      2600469504,
      1620679168,
      1210075935,
      2253011,
      4197644287,
      124841028,
      4178114556,
      3879428113,
      543433477,
      3880648730,
      1243237145,
      583032858,
      101862169,
      571171098,
      1666861848,
      3999294426,
      3887990576,
      1113268993,
      3889468162,
      1073848324,
      1074036736,
      16429056,
      1075019936,
      1074102272,
      1073815552,
      1074823168,
      1343299700,
      1343226888,
      1343225856,
      1343227012,
      1074921472,
      2781062595,
      1343227008,
      268435457,
      536870913,
      335527936,
      1074143392,
      2899181570,
      1074143232,
      1073938432,
      4263163143,
      1225275186,
      4026569473,
      1092220943,
      1621379402,
      1247363482,
      4294926485,
      4262107905,
      2953000754,
      4211406941,
      18372,
      926350875,
      1174713592,
      4054730253,
      4181067265,
      477854466,
      477352196,
      4262182132,
      1192765238,
      855700423,
      807663701,
      570684359,
      306375428,
      285471687,
      289532676,
      259015,
      272689924,
      1011020743,
      236253711,
      3759994942,
      2600580104,
      926350859,
      1206959112,
      3204507609,
      1107509669,
      1093222953,
      1094795759,
      1092567719,
      285406151,
      572309506,
      4160692480,
      4081564030,
      8982791,
      424269044,
      4263097624,
      572540729,
      4183226367,
      1194982921,
      574668056,
      3109091327,
      1175650330,
      4026544740,
      4270307439,
      147457810,
      4026621056,
      1087373831,
      126976,
      120782503,
      4034873200,
      3758098176,
      276768512,
      3342859802,
      4166067712,
      620773414,
      3206299666,
      1344731218,
      4043718781,
      1097598465,
      4031168280,
      1073759744,
      3222322968,
      252243990,
      570478827,
      4262084946,
      1198573375,
      3052484352,
      4160694016,
      3904765919,
      3764797681,
      3052411611,
      118947463,
      117502079,
      4292147199,
      4272375312,
      3186624310,
      926744091,
      701946,
      536870913,
      4291033087,
      267425280,
      412143617,
      2600548353,
      926744075,
      1687034,
      1175172600,
      445793793,
      4292212735,
      1923412548,
      3052986368,
      1176323588,
      4160697088,
      507641812,
      33679893,
      2162720,
      4160691199,
      4272422823,
      3187148599,
      1175078419,
      118685320,
      1206970669,
      654329492,
      570443454,
      1183991440,
      4020684,
      1485164544,
      1610807388,
      1483144164,
      1780267282,
      4177853189,
      4226373790,
      2970770022,
      1350908420,
      839135748,
      3521718816,
      4226164225,
      923053672,
      4173344544,
      3521028124,
      4272440946,
      3904702258,
      3053144048,
      118816392,
      1175995905,
      4160730126,
      264568733,
      1126284295,
      110865,
      4284610559,
      120913576,
      3912089083,
      4263002615,
      623150911,
      4043544577,
      4160684420,
      654376759,
      1176577279,
      4160690520,
      3104309058,
      1174843784,
      2550307073,
      4160701962,
      2972647337,
      2567084544,
      4160722945,
      3758358435,
      2567084033,
      4280219647,
      1006708481,
      2550191589,
      4160723201,
      891354903,
      3520540004,
      2269117960,
      2180507837,
      658243092,
      4160730372,
      264306525,
      4262780932,
      3036948283,
      4283889663,
      3216552304,
      407454272,
      17822065,
      4262780938,
      3036948283,
      4283103231,
      805419280,
      3758176519,
      553656320,
      4193843199,
      4261723148,
      1192765243,
      926940695,
      4160730395,
      327639,
      2550191372,
      4160723201,
      2550202181,
      4160723201,
      671154132,
      3963933954,
      3758163728,
      281276495,
      4261919774,
      3170907967,
      1745073424,
      1610815643,
      1112676492,
      4026555552,
      3522951189,
      120848038,
      3037773072,
      412837891,
      811011,
      4270196882,
      3489924887,
      4026584065,
      973207575,
      4272345594,
      3171944247,
      118685318,
      1746488138,
      3556509833,
      838955288,
      120782502,
      4270212976,
      1745553176,
      1611346692,
      121175718,
      4270213954,
      1746470678,
      3556509833,
      4272316504,
      1198524214,
      926084633,
      832824,
      545286149,
      4160684074,
      536936411,
      245040787,
      3522702136,
      3120566120,
      4293195775,
      3120562408,
      4292999167,
      148006938,
      621335548,
      3372489049,
      3121757441,
      3522872324,
      4262050824,
      3174053682,
      4160730419,
      559742937,
      4026570752,
      2567043084,
      4160692768,
      2567045015,
      4160722944,
      3904765901,
      559693875,
      3036799019,
      4163497984,
      4026546180,
      486668295,
      4160692800,
      4272357253,
      3170961204,
      119209606,
      570946113,
      1612335897,
      1610818304,
      121306790,
      3036759920,
      805577248,
      4288739326,
      1141908e3,
      4160626944,
      3904765880,
      557203457,
      4160730370,
      4272357336,
      3904702261,
      4270211074,
      805570332,
      1556226879,
      1422016586,
      3589946113,
      121437862,
      4270278512,
      587728670,
      3372494876,
      4164991506,
      989931780,
      4272411129,
      1198524222,
      1074757632,
      4262835463,
      2466330419,
      4258461695,
      1100489289,
      1234722945,
      1210337353,
      155722586,
      1228219545,
      673335970,
      1235427913,
      4294911283,
      4261780225,
      2953000755,
      4211406941,
      2961815024,
      1310733,
      4263022592,
      2449680184,
      2566922752,
      3674882705,
      1746946379,
      3506848392,
      1246390369,
      1759592522,
      1112611410,
      1229472074,
      1850232392,
      1850304567,
      1127770166,
      637616945,
      1076903985,
      4175624191,
      401664,
      3491965440,
      1211983906,
      1612812801,
      661711936,
      253896452,
      661711943,
      3963709474,
      1759651696,
      3489677954,
      721477683,
      3761295616,
      1861793,
      1245136950,
      3231763616,
      3507497218,
      547745871,
      588313152,
      2600489168,
      925953632,
      121171616,
      1880705840,
      4261976835,
      2953393976,
      688176624,
      1746653442,
      3891160339,
      3521915139,
      3689557504,
      4160692278,
      671152220,
      4031765477,
      4064289957,
      1356079884,
      173126e4,
      120647264,
      771811291,
      3761363456,
      1260397057,
      1612316712,
      570468612,
      4167563263,
      3964086020,
      587204464,
      2600493163,
      925953632,
      1243030285,
      4003491859,
      3999270712,
      2600560432,
      1751214306,
      1078674011,
      930147394,
      3963840739,
      4270335856,
      1755383568,
      4026755296,
      570555551,
      1112670248,
      4160727300,
      1136719938,
      124841031,
      1617634053,
      3886293248,
      2953298131,
      1341669165,
      1074921724,
      1074790568,
      1074660160,
      1074659328,
      1074660185,
      1074661376,
      3187719680,
      3187719680,
      3187719680,
      541635855,
      4247975933,
      1103674370,
      3187719438,
      1750114817,
      2287102097,
      83183376,
      1074660192,
      1074660156,
      1074659328,
      2127115875,
      903839551,
      912065409,
      193267027,
      67726849,
      18808832,
      8,
      1208025088,
      1065,
      524575,
      1,
      3675473921,
      1266763663,
      39652882,
      3187671050,
      44379,
      13933,
      51086,
      2032,
      63488,
      2097151,
      4294966319,
      4294967294,
      4294967295,
      4294967295,
      4294967295,
      4294967295,
      4294967295,
      4294967295,
      3525653809,
      2008406033,
      3221530246,
      1960919765,
      58683383,
      0,
      0,
      0,
      0,
      1949736541,
      2578713856,
      2728828948,
      810954295,
      73,
      0,
      0,
      0,
      954529,
      1954,
      1,
      0,
      0,
      0,
      0,
      0,
      977,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      18204,
      18572,
      1216225431,
      3610652250,
      700212955,
      589179219,
      872223388,
      2543798464,
      3909656392,
      2575427139,
      3554388962,
      2975770322,
      522045005,
      2382126429,
      2887369014,
      1891022234,
      3567616726,
      3477046559,
      303680028,
      2743190482,
      2395393588,
      3636685901,
      4095261267,
      1399870444,
      3150904494,
      815896798,
      3261069640,
      1147808464,
      2741204821,
      4134655783,
      3266301157,
      2773047815,
      3174741958,
      3248019887,
      1664000216,
      3450394607,
      1576093915,
      368006707,
      3351866964,
      3963819154,
      3254875774,
      2077101810,
      320184879,
      3279207210,
      853588649,
      3350820812,
      3085954052,
      3147962407,
      508421610,
      1069120025,
      3493216577,
      3218235020,
      2940772411,
      3132021990,
      4294967294,
      4294967295,
      4294967295,
      4294967295,
      1435021631,
      698643315,
      643647004,
      4024128319,
      4062378234,
      858993458,
      858993459,
      858993459,
      858993459,
      5,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1742197056,
      2305618452,
      243071096,
      1947506370,
      1540163526,
      3868718564,
      2177276869,
      2640780501,
      801750719,
      1076732275,
      1354194884,
      1162945305,
      1,
      0,
      0,
      0,
      50335744,
      184684544,
      3137376596,
      3942945448,
      3131240449,
      4026737415,
      587250267,
      1198571360,
      406893872,
      1547911753,
      169619969,
      3506782637,
      822194781,
      1101683780,
      1566776084,
      889279827,
      822202875,
      3174093295,
      24969,
      3890356996,
      3890225926,
      252385410,
      725627703,
      990369792,
      805400579,
      1116733705,
      1198576117,
      2013284358,
      3040364400,
      1292116741,
      3155193899,
      4291557375,
      553693448,
      3174068265,
      1343229007,
      3210748674,
      1766176112,
      3004497924,
      1881875200,
      4263309313,
      3118692587,
      2972612774,
      856227875,
      2144927776,
      4257804289,
      570425379,
      1880765225,
      2975561835,
      2036559978,
      989934081,
      2040754531,
      2015363121,
      4026548314,
      3758291897,
      4026531872,
      3178297478,
      3210748673,
      33616452,
      1612335873,
      1187006320,
      3758153984,
      1186996482,
      2047063408,
      851972,
      2013313435,
      3105388705,
      855788042,
      1720916571,
      4173000704,
      50394688,
      1125345282,
      1776508931,
      2972414501,
      1201143840,
      1116463106,
      1912721920,
      1187036528,
      1343299584,
      3758170368,
      553731776,
      620803440,
      1631911950,
      4026531844,
      2970024135,
      2322725,
      1880961833,
      2971892259,
      1915054563,
      2142475,
      1258702744,
      2973464603,
      2972281121,
      3105581411,
      1749680160,
      4163760128,
      1187036528,
      1343227336,
      3758180352,
      1343228476,
      3107027457,
      1766025473,
      3489809049,
      4026558538,
      1198569500,
      1224886273,
      3758825984,
      1343228272,
      1343227296,
      1224886273,
      3758301696,
      1343228316,
      1343227316,
      2972940419,
      4026578183,
      587266151,
      3155128579,
      1175668382,
      3036881409,
      4254724097,
      1184283655,
      570450241,
      570515842,
      3044044938,
      1768095748,
      1759228315,
      2036707723,
      2049159549,
      2023995755,
      2142515,
      4250923009,
      1118533987,
      3758412271,
      2105664,
      4246138881,
      3178293225,
      1275442544,
      890521125,
      3422635526,
      1202761984,
      3522839212,
      48496,
      1343228456,
      3052863507,
      202371648,
      385937984,
      1309619032,
      2466340865,
      415856651,
      721778763,
      1181012474,
      1624340616,
      2990555140,
      6505413,
      425398253,
      264242715,
      67126051,
      1127957251,
      10772499,
      1369611009,
      1116942892,
      3187134948,
      1343228456,
      12602114,
      2969650200,
      1198536708,
      1343225988,
      439800,
      906625031,
      294897,
      3114874660,
      415398019,
      3107158421,
      4160714752,
      7077865,
      2281773248,
      2339529,
      2010723081,
      1241812003,
      412811693,
      587274589,
      2012439141,
      3187146808,
      1343225856,
      637646328,
      2021750979,
      2013265924,
      4160700574,
      1259667405,
      1293182978,
      54467823,
      3490988570,
      2970843235,
      721516899,
      587321603,
      1079212322,
      595620131,
      889324330,
      1714291501,
      1850802779,
      3506586126,
      721435393,
      4064399865,
      1610810112,
      1719559742,
      855734371,
      587231587,
      855736547,
      3187176035,
      67109888,
      327952,
      1129849652,
      3037743878,
      268480,
      875585674,
      2015568432,
      4222154750,
      1881350913,
      3171991360,
      1343228572,
      1783019e3,
      2024996868,
      2980249648,
      4287559679,
      1776511329,
      327695,
      989948320,
      574633792,
      1116160011,
      440588544,
      1780576554,
      415852584,
      4220057598,
      4160741378,
      393081,
      1768126762,
      1633884315,
      2283498147,
      570443672,
      1452952329,
      3674876416,
      587276575,
      1082867729,
      101261776,
      3691063839,
      3758121483,
      3170891,
      4267243519,
      1187036664,
      1343227008,
      570471927,
      1452952359,
      3674876416,
      587276575,
      1082867729,
      101261776,
      3691063839,
      3758121355,
      1766154699,
      1768843756,
      2039395,
      2021888768,
      2466267191,
      2971644243,
      4160684072,
      3761242021,
      422734251,
      3642966682,
      3760266140,
      4281530367,
      910191019,
      1117687809,
      510055174,
      1075715682,
      3506979354,
      3758489638,
      2650800187,
      1117991744,
      1115046262,
      3105832998,
      1781006369,
      4215404542,
      1781046017,
      1746499866,
      4160625088,
      3472159,
      3503369216,
      2124459,
      1201178715,
      3502974976,
      1187036663,
      1343227008,
      1310111216,
      2285088901,
      983044,
      2449547264,
      373515,
      427460723,
      570507475,
      3491054099,
      2284987264,
      433193627,
      2995919186,
      2869052186,
      553786776,
      4257675263,
      1113063427,
      2998944088,
      2869082403,
      1881376987,
      1885538843,
      889297665,
      1118516226,
      2953171422,
      1187036656,
      1343228968,
      4064654608,
      1275404813,
      1696614661,
      4160692224,
      537001765,
      1881158747,
      1187036432,
      1343228032,
      1343228076,
      505335,
      4274059263,
      2416011268,
      2105664,
      4160645502,
      1260255968,
      2015044099,
      2466250781,
      1031825651,
      1117395670,
      4131836179,
      2228340,
      4160692493,
      4131847533,
      597426634,
      1259566115,
      2015074304,
      571095188,
      404779555,
      4205377534,
      28762114,
      620764022,
      595599936,
      463149906,
      3640672915,
      4131782675,
      570425556,
      1117395300,
      414306821,
      1547765833,
      839013537,
      418244599,
      3709697,
      4160712989,
      3187146105,
      1343229005,
      1267512816,
      1746010133,
      2416029829,
      3489677978,
      1267327169,
      1117415530,
      3770470400,
      318566976,
      1487555462,
      3489677978,
      4064469173,
      1756037633,
      973160467,
      3489677971,
      4064338093,
      1764365056,
      3489677978,
      1760092327,
      4160514543,
      637598977,
      1760080160,
      4160499967,
      457979,
      1282959595,
      1266193152,
      2971367451,
      571482880,
      3767493091,
      1772841442,
      3506586266,
      1117743459,
      2978926667,
      419122033,
      3628346115,
      1215111524,
      4200331262,
      1956848385,
      1634155266,
      23131712,
      1214982016,
      3760612067,
      2818703417,
      4242864127,
      3677366272,
      1214456164,
      4199020542,
      1214618370,
      164758746,
      26960546,
      215698019,
      52107419,
      2600690403,
      1090581056,
      266011803,
      4064441571,
      1634140928,
      1621128358,
      4160643299,
      562100782,
      1213867920,
      1616970377,
      1612712137,
      4196792318,
      1751280043,
      3628352147,
      587227619,
      597713315,
      1650656603,
      570548226,
      662757436,
      2091000577,
      1117405235,
      586207541,
      1184106002,
      1246534400,
      2466268259,
      2550145792,
      1096499842,
      3007529779,
      1772841322,
      3525591706,
      1212555568,
      4194170878,
      1768594177,
      1667459745,
      1760256547,
      408655872,
      1663191359,
      1116234787,
      3000621057,
      2210185,
      1880043872,
      570290757,
      4064306145,
      1705054464,
      536936481,
      1879585122,
      891316961,
      1116431717,
      572576517,
      1125354019,
      536904227,
      555737161,
      1082671121,
      1746995538,
      411631762,
      1107453962,
      578867699,
      93481573,
      3523756715,
      1102463635,
      1186218614,
      1102463637,
      1169441398,
      1117114371,
      1116983810,
      1650709248,
      3118103714,
      64627969,
      1083510482,
      101851888,
      1755715738,
      9571410,
      1746278578,
      3507307054,
      52103963,
      4064371875,
      1684210432,
      1126918163,
      589324307,
      1127940130,
      1880306272,
      4064635299,
      855712509,
      1745576355,
      1124283491,
      536961035,
      4160702734,
      537001407,
      2953146400,
      1187036656,
      171066965,
      2656915799,
      179400496,
      1343228124,
      1343228673,
      460587177,
      1343228700,
      537402368,
      65537,
      335527936,
      33554177,
      1343228176,
      1754483202,
      1620261696,
      1187006320,
      1343227352,
      1258927376,
      2022861402,
      4064653586,
      3758183665,
      1691481668,
      1792625157,
      805399184,
      474636944,
      1241735898,
      3171960736,
      1343227948,
      1343227352,
      1343227436,
      2971710832,
      8407827,
      1745098944,
      1276305410,
      1009561857,
      1768257891,
      1902326529,
      2144541,
      4232378367,
      2016141332,
      587313427,
      3759108203,
      1906473123,
      1760276747,
      2142483,
      4196397057,
      3106633963,
      2124075,
      1630223105,
      4196462593,
      1187036528,
      1343228456,
      1343228316,
      3044016131,
      1616923657,
      2977112064,
      1785220360,
      4229887999,
      1785415687,
      3506520707,
      1588012,
      4229363711,
      536945408,
      3178263139,
      1343228016,
      1343228032,
      1343228520,
      1292481904,
      1835756162,
      1117388804,
      1749078282,
      4292540415,
      1806416152,
      412838498,
      1208116139,
      4248238079,
      1187036528,
      1343228032,
      2013640048,
      15419917,
      570431643,
      1616519488,
      2017746970,
      1084313098,
      407996530,
      2154923010,
      561295701,
      958445828,
      408028745,
      998275201,
      1612333905,
      1616527434,
      1187036528,
      1343225984,
      1343227336,
      242960,
      1224876545,
      4160702466,
      3172006974,
      1343227416,
      1343228360,
      3037733376,
      554519559,
      1208425891,
      4026628058,
      571341212,
      4160618529,
      4064737433,
      4160704753,
      3172007907,
      1343227352,
      1343228360,
      1225504016,
      2145000779,
      3506842113,
      318829120,
      2223720456,
      4222023679,
      704831496,
      570478852,
      2010793989,
      4221499391,
      4292147199,
      1187036432,
      1343227352,
      1343228360,
      1343228404,
      1277736304,
      1780639745,
      1749221381,
      3509731985,
      1772272491,
      1117415907,
      2095173933,
      2091039577,
      595636586,
      94071394,
      1095320218,
      1112099614,
      564150283,
      408618313,
      446373891,
      562094084,
      1789009924,
      408028489,
      1768311066,
      3506520718,
      3758301456,
      1116614913,
      555798785,
      4064297736,
      4160688628,
      2972777248,
      2317493120,
      591454209,
      1125354018,
      1259176483,
      1788504105,
      3507503761,
      2975492202,
      1931092481,
      1943679494,
      1985622553,
      1989818910,
      2010788613,
      4287952895,
      4160702468,
      3178298495,
      1343228124,
      201859072,
      1343227352,
      1343227948,
      3834380121,
      1258823936,
      492483856,
      1753380817,
      2063708466,
      696197634,
      973199616,
      2010788613,
      4285986815,
      1187036432,
      1343227352,
      3044025088,
      493177873,
      1646491627,
      855800581,
      3640667519,
      1117403905,
      493015044,
      587364307,
      3759043363,
      1116432515,
      492883973,
      1116436418,
      570610177,
      1116435234,
      776448,
      1646469121,
      4160731411,
      536936271,
      1187036528,
      1343227352,
      308592,
      873463822,
      168414242,
      1125713451,
      3121199659,
      1243460251,
      3506449921,
      1276987932,
      1658937954,
      39387186,
      4290967551,
      1260041064,
      759130653,
      1788533031,
      838926369,
      4064699034,
      1654813228,
      591350293,
      4064305698,
      1642209792,
      1134371328,
      1638228322,
      4064621058,
      4026606529,
      1759770840,
      162346303,
      1625495899,
      425421091,
      771842339,
      2216196,
      4160702469,
      3758422835,
      1683770115,
      4160741377,
      3178299141,
      1343228404,
      1343228360,
      1343227948,
      1343227352,
      1343227436,
      2047063312,
      1258535211,
      2145071878,
      4160729355,
      3172007643,
      1343227352,
      374128,
      4160702476,
      1755970413,
      293123,
      3640672921,
      570490905,
      4160684072,
      2974875501,
      549581381,
      1779649029,
      1754362147,
      449557211,
      4160708755,
      3178299057,
      1343228360,
      1343227352,
      4131697936,
      570500065,
      1208174850,
      4209637375,
      1187036432,
      1343227296,
      1343228272,
      2019183362,
      1612335874,
      1187006320,
      1343227336,
      1343291392,
      2961552880,
      503299,
      3145740,
      570490897,
      4160721665,
      3014196265,
      1929246287,
      989956147,
      1116975771,
      620812334,
      1467316275,
      3624021119,
      3657706752,
      755032102,
      578804481,
      578764820,
      1100104354,
      1112674285,
      1084965012,
      3000704032,
      1117565668,
      471390464,
      2020821519,
      2999224338,
      578820251,
      43168411,
      587285274,
      3677281,
      4160701337,
      3106470363,
      595636501,
      1125910628,
      3758489632,
      2600542208,
      2970835995,
      805393467,
      2953177081,
      1187036656,
      1343228968,
      898551,
      4064280592,
      1319168,
      4278974461,
      2341357,
      555688462,
      868417568,
      1880765439,
      1897544205,
      2165979650,
      1922707972,
      817449549,
      1750231187,
      822035275,
      2835421339,
      2466324996,
      4275501053,
      335475264,
      1390561863,
      755097736,
      555733275,
      2116163,
      1750231187,
      4131799883,
      412815738,
      2466325056,
      4274190333,
      2835415072,
      807870980,
      4273797117,
      1939403334,
      570949664,
      808132875,
      4293652480,
      4064339932,
      514527745,
      3624551059,
      3640732544,
      3892001665,
      3512675072,
      1612921608,
      1617113863,
      527360090,
      773799679,
      771807278,
      4064727380,
      577270208,
      4026531872,
      4131848158,
      572916014,
      2097159,
      4292341760,
      553710144,
      2097157,
      4272289789,
      273151558,
      556662818,
      4181522431,
      1939403334,
      554377736,
      4026531872,
      2293684,
      843991836,
      2195948003,
      2246271462,
      1676117731,
      2165538835,
      3760678373,
      1040137509,
      3508733803,
      3117222125,
      1908470342,
      2105960,
      4289458176,
      1118574629,
      2015612952,
      3507170049,
      570837774,
      2123801,
      4180342783,
      1408300615,
      1746477574,
      4179949567,
      3891016705,
      3506777345,
      19854918,
      2105894,
      4287623168,
      3187548160,
      1343227008,
      4294945365,
      4294935193,
      1073741844,
      505336,
      4197382143,
      1745123587,
      3489671967,
      1264574641,
      1117415458,
      3769421824,
      721451875,
      3769159680,
      863992610,
      1075707926,
      3489677850,
      2074337441,
      722418433,
      3768375552,
      1263947093,
      1751343147,
      1755537515,
      2078498987,
      3507235587,
      1213341970,
      4026561326,
      571670288,
      4160571728,
      1945042445,
      1991145070,
      1945034853,
      1991145070,
      723743534,
      3627208781,
      3493735194,
      721475626,
      722653277,
      3765227520,
      1990193734,
      1212358948,
      4277399552,
      4131782661,
      2756814,
      4160692491,
      595654821,
      1886060584,
      3351049,
      805839112,
      4280020992,
      1939403334,
      571080744,
      806363408,
      4279496704,
      571146280,
      489890052,
      4026544160,
      3761307404,
      3493538587,
      3494390558,
      724230209,
      3624259602,
      3491506981,
      724050177,
      3761819661,
      3493604143,
      3493473077,
      553967667,
      4026550311,
      587464380,
      3759562755,
      2105602,
      4259117055,
      554491961,
      367130182,
      4026550304,
      571276974,
      554229766,
      366605894,
      4026550300,
      571014822,
      4160553001,
      2162083,
      4263704575,
      501997603,
      2980282331,
      1932206849,
      1944787163,
      3758961464,
      2095260163,
      721567763,
      889704713,
      2011904769,
      587325445,
      855929643,
      857437163,
      2127467,
      4251908095,
      553902087,
      4160702472,
      553908387,
      4160702472,
      3733663,
      4167497727,
      1187036664,
      1128420181,
      1343227352,
      1396855637,
      1343228360,
      1343227365,
      1343228404,
      1208857872,
      4278382592,
      2052803340,
      4160729355,
      554760239,
      4160571401,
      1258945912,
      1647104,
      1879716196,
      828702745,
      1667082,
      825242417,
      1880780810,
      1187036432,
      1343228476,
      1343228016,
      1343228572,
      3037743886,
      1276016666,
      839170378,
      1663191309,
      1674660365,
      1104015941,
      570515921,
      556298266,
      4160571399,
      594607440,
      1935876608,
      1965243238,
      1208306438,
      4026556890,
      3172007623,
      1343229006,
      1343227352,
      1343227396,
      1343228360,
      1343228124,
      308496,
      1880640262,
      544208452,
      4174313471,
      4293195774,
      4160729372,
      4160749515,
      3172007847,
      1343227336,
      536917264,
      4293588991,
      1258496513,
      1612333650,
      1696228762,
      1187036432,
      1343303680,
      621000176,
      2961657018,
      1077246054,
      3506449667,
      587212032,
      721442531,
      555735844,
      1075388929,
      567296138,
      723453449,
      1670044673,
      167424e4,
      9980592,
      574625921,
      1081763855,
      1077553088,
      432033709,
      570777602,
      3573614326,
      33944129,
      14370986,
      1616517147,
      50393667,
      4064286921,
      1611338496,
      570976417,
      4160637093,
      571015067,
      4160645217,
      4131848087,
      598082689,
      1880312481,
      1319219693,
      2171424,
      4160553008,
      654376121,
      1895244576,
      755069107,
      2216205,
      863914649,
      1218080787,
      824189463,
      4239063037,
      3866676,
      1928818997,
      587325457,
      1899167796,
      2192119,
      1251233427,
      822673456,
      4166973439,
      320467526,
      587358323,
      3507569181,
      555170561,
      1334723417,
      822693518,
      3145786,
      4160690273,
      570685517,
      1616530315,
      4064698683,
      1618150345,
      55899718,
      4131800768,
      755040952,
      855953664,
      554454405,
      2818793578,
      1621893721,
      4160643307,
      3111714625,
      2584058115,
      2600730632,
      1073955600,
      1125335050,
      3573875290,
      553797756,
      2151893628,
      4281399294,
      1216029568,
      1610809947,
      4064289664,
      73077760,
      2154586819,
      4219533311,
      2154580086,
      4219271167,
      540668485,
      327217728,
      1299415147,
      4294899710,
      2629921,
      4234147837,
      1023353609,
      855861099,
      1680631723,
      4281268223,
      1248676716,
      1265460459,
      4160643098,
      587333453,
      2466267235,
      4089427570,
      624201567,
      1130208e3,
      418204519,
      909115438,
      3000072242,
      1281732986,
      2695728,
      4160552992,
      587267103,
      3059904563,
      2016097585,
      721430273,
      3780628480,
      3059933190,
      3489672193,
      2432754009,
      3889732608,
      4276811774,
      3489671168,
      2351433,
      2015179564,
      116072174,
      587257093,
      4273207294,
      3629723137,
      771875134,
      3778795520,
      3507432705,
      858587171,
      686105,
      1100619347,
      3000126282,
      1880765285,
      3489671426,
      1263132957,
      3776608221,
      3510709509,
      1780836967,
      1768097983,
      489570049,
      12124208,
      4160590593,
      2082733046,
      3506842369,
      3735600,
      587831809,
      4270192638,
      721608711,
      3199240,
      2583756857,
      4160627464,
      1613299324,
      3759940352,
      3507366659,
      1613430824,
      805869825,
      4268816382,
      3657571843,
      839974914,
      400216335,
      1617642259,
      655091692,
      3489671940,
      3334386,
      1261199403,
      3263417219,
      1611884571,
      1747511264,
      3674220544,
      3772768497,
      721493931,
      570611801,
      1759935779,
      1087773394,
      414616098,
      788532279,
      1780535671,
      755395169,
      4160606526,
      2099510188,
      1784769056,
      3493669632,
      43721600,
      3761849118,
      1343227008,
      1073971204,
      1073975300,
      1073905664,
      1343228680,
      1343229005,
      1343228973,
      1343228982,
      1343228448,
      1343228360,
      1343228476,
      1343228564,
      1343227996,
      1343227336,
      1343228968,
      131164,
      1343228272,
      1343228316,
      1343291392,
      536936448,
      70640,
      1343291536,
      1343228572,
      1343228224,
      1343227359,
      1343228140,
      595636499,
      1126040219,
      41887616,
      1127350330,
      4263180286,
      3489671168,
      593485954,
      1134166058,
      2339178,
      2014982958,
      858718243,
      1262909465,
      2014949665,
      1116808966,
      3765948416,
      111898650,
      759157762,
      3764574250,
      87255398,
      654684427,
      1764221036,
      219678011,
      3522702080,
      578823152,
      418579995,
      1116931218,
      654629121,
      602988638,
      102439415,
      1116936443,
      1119344887,
      671144203,
      602984782,
      418383387,
      4160627458,
      4064411072,
      418775808,
      671148017,
      3762409683,
      4160448736,
      2993552803,
      1759555936,
      415263331,
      4160436225,
      2972253595,
      1780574432,
      755001954,
      3760511522,
      755001571,
      4131904264,
      1116430592,
      1784862724,
      1116412059,
      3888699670,
      545269488,
      429458998,
      1115751552,
      1784862913,
      429004954,
      3636216450,
      721466075,
      1780535723,
      3658099968,
      4160627457,
      3758882182,
      1759603298,
      4160580128,
      536935117,
      4064337926,
      587403776,
      4252628990,
      3505793024,
      331019846,
      2015304219,
      654827520,
      3060949095,
      1755531270,
      3059894168,
      3206604454,
      2466259713,
      1631906,
      1187047404,
      1343228972,
      1343228224,
      4131829008,
      4160618600,
      1258618204,
      721516699,
      4026585345,
      4160748317,
      1187052959,
      1343227008,
      3037733376,
      1208437510,
      2048619098,
      3640667007,
      1225078828,
      582350404,
      4262918142,
      1187036432,
      1343228016,
      1343228520,
      1343227020,
      1786923782,
      3037752667,
      3506782874,
      4160710720,
      3104373111,
      4292802559,
      1187036432,
      1343228032,
      2961683952,
      4160655365,
      2030304869,
      723544069,
      3770863616,
      1747602279,
      3489677978,
      1315365053,
      3416368,
      4160553008,
      1248131708,
      1746091052,
      989941603,
      1659068435,
      536897643,
      2049598819,
      2449563707,
      570520122,
      1764384890,
      2449633912,
      1671586850,
      2600561002,
      1675792899,
      2083061810,
      1880175149,
      1075454591,
      688660049,
      3767851264,
      471135814,
      1129390339,
      2432976482,
      2053741316,
      1116822738,
      3766931456,
      1618485776,
      2019247203,
      1108579072,
      414633995,
      3276841,
      3377017104,
      1745470025,
      571498513,
      1133746944,
      2600506112,
      102394094,
      106616084,
      587257096,
      2099864483,
      855935594,
      990032129,
      3758637907,
      110861056,
      4064335108,
      1117655808,
      3758414089,
      2466290435,
      1119066880,
      2600587267,
      3511823114,
      2600787973,
      855808513,
      705315939,
      1211289870,
      1772788482,
      1589251,
      1777047811,
      4241618942,
      671097610,
      4160737602,
      3762880335,
      721451035,
      4064333881,
      1151601752,
      1880311394,
      570556451,
      1880765274,
      1920672513,
      4064719670,
      4131745840,
      1226990505,
      1692492448,
      4064305697,
      1642139904,
      1638277376,
      2187617,
      4210683904,
      910125283,
      429590966,
      1763926243,
      1629690267,
      729774635,
      1259853827,
      1637638755,
      1180819481,
      962086933,
      4160643680,
      3759340877,
      4131717168,
      1225482965,
      4261083134,
      587456523,
      587390976,
      1275945083,
      4160618528,
      2161863,
      4160632876,
      2550529219,
      4237096958,
      3186667527,
      1126158603,
      1343228076,
      1343228676,
      1343228016,
      4294967039,
      1343227040,
      1343228476,
      1343228520,
      2013995616,
      3037732864,
      708853786,
      2992361755,
      1115912266,
      709024272,
      2295124245,
      3507629072,
      1208549409,
      4202164224,
      1225261090,
      4185192445,
      4195678207,
      3758497793,
      3506711105,
      4228052991,
      4242733054,
      3172001782,
      1343228272,
      1343228016,
      2013995616,
      3037732864,
      706756634,
      2992361771,
      1115912266,
      721345040,
      2286735653,
      2295053084,
      1209119499,
      4249155582,
      1880909827,
      1896030977,
      4193056767,
      3759546369,
      3507759871,
      3113453643,
      3112405195,
      2048543497,
      3506514435,
      1914321409,
      2014982964,
      3506514435,
      1880766977,
      4226611199,
      4239063038,
      3172001766,
      1343228272,
      1343228360,
      3052882856,
      66807839,
      3781809152,
      604065190,
      4026531880,
      2882237,
      858792479,
      1880903331,
      2016637228,
      1117929498,
      3770405120,
      3506448898,
      704700643,
      3773288448,
      1581408,
      2415935496,
      3489677835,
      2992365726,
      3674221312,
      2678912,
      4244043774,
      2020839425,
      721840133,
      721997831,
      721473643,
      3771715584,
      421822507,
      2289229928,
      688065041,
      3624194101,
      3490720001,
      3491506434,
      688906434,
      3770667008,
      300807750,
      2630177,
      4175624189,
      606161798,
      2003531803,
      1267064912,
      1750671890,
      4160553e3,
      2685143,
      553656835,
      4160630792,
      605224383,
      3000164418,
      3489671680,
      1266475170,
      1754857512,
      2022406348,
      1125909028,
      4160552994,
      570554561,
      501752071,
      4255840254,
      3000164398,
      1265940794,
      1613430818,
      4160625832,
      604306849,
      508682276,
      688036864,
      4131837976,
      8979292,
      839080139,
      480780702,
      4183750655,
      679411780,
      3001342209,
      2351114,
      2973442304,
      413796442,
      1431992402,
      1884363098,
      3891673858,
      872555267,
      1886089260,
      1264508930,
      1881896987,
      3000207602,
      3640672930,
      2583802595,
      3763433747,
      721778803,
      722063362,
      3763720205,
      509249651,
      3629197950,
      2640467,
      1230270547,
      1380053573,
      4227528702,
      2289098928,
      3628410881,
      4160729792,
      3769105227,
      721516659,
      2293485886,
      3510315783,
      725654272,
      4131705144,
      2630625,
      4160637255,
      3768187886,
      2293451331,
      3010033681,
      1108025854,
      1758646570,
      10203867,
      3005765784,
      3106105411,
      2016617056,
      3490071059,
      3268638,
      671106968,
      3766603776,
      2293426164,
      3114928658,
      721465947,
      2020923922,
      1211152772,
      4230674430,
      1612474371,
      1896030978,
      4174575615,
      2293424238,
      713077530,
      1227673635,
      3115939849,
      4160636967,
      1278016571,
      4160618528,
      2161719,
      942416129,
      4215339006,
      2105601,
      4215076862,
      1757536342,
      1116371081,
      872534028,
      3504811013,
      10569762,
      1745360905,
      3522308096,
      1209985013,
      2678784,
      1108550240,
      2992361946,
      721451122,
      704698899,
      2289291732,
      3520146176,
      755140853,
      604099022,
      1208908291,
      1101283996,
      4226086910,
      1113876483,
      1896177692,
      704767928,
      704892930,
      3887976478,
      721455219,
      2047005114,
      3624020482,
      4213569534,
      1896079386,
      1187045400,
      1343291544,
      1343228272,
      1343225856,
      1343229005,
      1343227336,
      67699460,
      1343227296,
      1343228316,
      1343228456,
      721455219,
      553832860,
      4209440766,
      4214814718,
      1260069504,
      1696203410,
      4145081904,
      117167639,
      1310250261,
      2979294644,
      4037343892,
      4034984624,
      1082467585,
      1844584705,
      1076513553,
      1132553629,
      1100619347,
      4160620608,
      1135410799,
      83617771,
      4160738565,
      578878095,
      51530505,
      4064306458,
      1109341152,
      1258803210,
      721448219,
      578869764,
      101862147,
      3758187802,
      4202493951,
      1187036663,
      1343303680,
      1343291392,
      4064694051,
      4064695633,
      537089629,
      544236152,
      4064305912,
      1664626689,
      1939403334,
      855734296,
      1202237704,
      1260120058,
      1202725376,
      1140982290,
      3522839194,
      1202735896,
      678887428,
      678613012,
      1202245644,
      3505727587,
      3522439288,
      268694080,
      1242636545,
      56304449,
      3124230142,
      855734296,
      114837416,
      3758412282,
      1880639408,
      114832129,
      2150906,
      3890104232,
      160000441,
      2952590527,
      1198551096,
      155216312,
      2952590527,
      1198553144,
      1074200576,
      1459588068,
      536870912,
      3052937728,
      2051080203,
      1912733700,
      4064327961,
      1125335552,
      4064403459,
      1916944640,
      2023834379,
      4064850193,
      1125319168,
      637630754,
      510132245,
      1081229701,
      1898084384,
      1125974893,
      4211275774,
      570456551,
      415236219,
      2997682211,
      2147824425,
      2036559898,
      989948258,
      1758687587,
      1624455937,
      2970318947,
      1910915198,
      3036855800,
      4210227198,
      1895939078,
      1184262144,
      3205756924,
      4160630828,
      1766046307,
      1880760833,
      1083402331,
      1916072518,
      1192254162,
      3037755907,
      2972936513,
      1892360961,
      1631789824,
      1623941387,
      1762385934,
      2014034275,
      570538323,
      1631809738,
      2970314891,
      3758311320,
      2970184065,
      4201314302,
      536919312,
      4064723213,
      1551921214,
      1615355912,
      3039905648,
      443303533,
      10487972,
      4160636549,
      10616699,
      1747469826,
      4160512042,
      1185808059,
      3052453169,
      529379463,
      1181286414,
      2936022016,
      1618633080,
      2014546090,
      856096923,
      14354651,
      1184701131,
      2018730171,
      1627087163,
      2015070379,
      3641721507,
      6457387,
      2288671443,
      1561469311,
      4160711032,
      1757085646,
      1355808931,
      872507643,
      1627068443,
      604039146,
      1769603120,
      4160645241,
      1761540417,
      2015004843,
      3642442402,
      2023364891,
      448162107,
      1631263387,
      1769695545,
      429398105,
      4269340668,
      10709178,
      6445267,
      2284526326,
      1523804537,
      428378218,
      561995026,
      4288804863,
      3890164737,
      1761101501,
      3186667527,
      308496,
      4188338174,
      808189984,
      4188076030,
      3187719440,
      1363497269,
      1310523507,
      1237143105,
      1593134357,
      16996197,
      1912668416,
      1651536737,
      2037543525,
      1663986032,
      1744858479,
      1936749684,
      1915694906,
      1651536737,
      2037543525,
      1663986032,
      1680829807,
      1667855973,
      1347563365,
      1702248242,
      1869181810,
      2013347182,
      2021161080,
      2021161080,
      1375762552,
      1651536737,
      2037543525,
      543772704,
      858935378,
      1375744053,
      822102352,
      1769104128,
      1936614774,
      0,
      1733519171,
      1738041171,
      1739614091,
      1765697909,
      1836345404,
      1748778604,
      1046765925,
      1952804156,
      1952981089,
      1697476724,
      1986622833,
      1701978685,
      1936028262,
      1663050344,
      1702129263,
      574452846,
      1381317424,
      656883020,
      1010708258,
      1647770159,
      1048142959,
      1768187218,
      1952671090,
      543649385,
      1008758644,
      1701988605,
      1042939238,
      4251004732,
      637297195,
      1861955388,
      1769498550,
      1180002627,
      1866604594,
      1869378671,
      1919247457,
      774993440,
      1867319856,
      980182372,
      1866598944,
      761557601,
      201147465,
      1343228448,
      1343228564,
      27150,
      27163,
      1343228680,
      1343228456,
      1343228272,
      19733,
      33292298,
      1539,
      131080,
      922880257,
      66048,
      67705216,
      134348800,
      117460998,
      1073905925,
      84344832,
      4194818,
      17041664,
      16712192,
      84344832,
      4194819,
      2214921984,
      16386,
      34603282,
      1073741824,
      994954,
      33620224,
      1310979,
      1230438403,
      1112757582,
      671155328,
      1769366852,
      1850303843,
      1718773108,
      1197826913,
      4475221,
      1667398478,
      943272759,
      925708643,
      761553715,
      929194804,
      1647851821,
      825830712,
      1714970931,
      1647796579,
      8205926,
      16777216,
      786688,
      536872963,
      138444808,
      32896,
      33554448,
      67305476,
      1049600,
      95424512,
      84332549,
      1946355664,
      36241938,
      537592103,
      2621942,
      620757092,
      33226809,
      1225324837,
      1480934478,
      1414014461,
      552739149,
      1176566018,
      1180000079,
      1415074866,
      4211286257,
      202116425,
      1022037519,
      1465077136,
      775179849,
      134348849,
      131073,
      4160749570,
      65665,
      65537,
      4294901760,
      3,
      41,
      538976256,
      538976288,
      538976288,
      827605318,
      538976310,
      134282987,
      185206792,
      134744072,
      201917700,
      269422093,
      2321,
      2032130,
      3844079616,
      4278386689,
      33554687,
      0,
      4278386688,
      33555199,
      554632448,
      270270720,
      1625227269,
      1166661853,
      3533458631,
      1688116581,
      40842,
      1539,
      1632763905,
      1700950131,
      544830066,
      1375758672,
      892547664,
      1866604592,
      29807,
      12452030,
      1794665208,
      1797024540,
      1792961246,
      1803840324,
      1805675424,
      1825336524,
      1806724016,
      1809607644,
      1829530632,
      1838181776,
      1843949004,
      1846570488,
      1847881252,
      1849716288,
      1851551324,
      1853386360,
      1855221396,
      1856007840,
      1856794284,
      1858367172,
      1859940060,
      1846177290,
      1868066556,
      1878552472,
      1884057676,
      1887989896,
      1889824932,
      1889824932,
      1895461114,
      1906864552,
      1896116484,
      1906864552,
      1815899188,
      1818258500,
      1821142132,
      1823763592,
      1814457302,
      1824812252,
      1803447548,
      1828089092,
      2147521542,
      1216863763,
      2156040354,
      1169786402,
      619814786,
      4294837395,
      1217845427,
      919139,
      1103550259,
      2281882136,
      3218951805,
      137873035,
      544655027,
      544622131,
      3289072280,
      3289976935,
      1082131635,
      1217878195,
      8853299,
      2281882136,
      137873035,
      544655027,
      544622131,
      3289072280,
      76746855,
      1488191476,
      3288942743,
      8869683,
      2281882136,
      3219998465,
      141020683,
      545148467,
      137873035,
      544655027,
      544622131,
      926723,
      437763,
      1217909907,
      120841409,
      1320353934,
      1219690951,
      4273160334,
      951255326,
      3256353223,
      2268301314,
      2864513990,
      137873035,
      544655027,
      544622131,
      437763,
      141018123,
      1217909907,
      2696533225,
      143115787,
      544622131,
      267908883,
      2281882136,
      143115787,
      544622131,
      404995,
      120823777,
      1320354046,
      1219690951,
      4273160446,
      951255326,
      3256353223,
      4147349506,
      2281832902,
      143115787,
      544622131,
      404995,
      267908115,
      1083049779,
      15617715,
      1082607795,
      18808499,
      9320627,
      1624211,
      2281882136,
      544622131,
      137873035,
      544655027,
      208126987,
      568599603,
      2919465984,
      1108606982,
      120816642,
      949174720,
      2125660183,
      2700673479,
      29816627,
      2281882136,
      29804339,
      2281882136,
      1947436854,
      76746750,
      1323500032,
      680782484,
      4172481044,
      118685912,
      2689400832,
      1947436854,
      3427340286,
      33555603,
      3969139171,
      3083174653,
      2115209014,
      56823806,
      1157433358,
      29676387,
      3181989377,
      4294856211,
      18744371,
      8816435,
      1324179,
      18150579,
      14103603,
      9726131,
      29836339,
      1088308403,
      9731763,
      2281882136,
      268334099,
      1619449651,
      1486077977,
      2822570487,
      67339795,
      3178333238,
      143115787,
      544622131,
      403075,
      267910675,
      1103529779,
      15126195,
      1103579315,
      18808499,
      29800627,
      1624211,
      1192462338,
      2686058494,
      29812531,
      2281882136,
      1103558451,
      2281882136,
      76006411,
      3425244277,
      1215812627,
      7861395,
      546596403,
      204981899,
      544654387,
      4279665811,
      273923,
      236183705,
      3558015013,
      3960031383,
      544621619,
      4279633043,
      3768139796,
      2426515,
      1216861203,
      2654401617,
      544621619,
      4281730195,
      470057315,
      2255623417,
      539213981,
      2281832900,
      204981259,
      544490547,
      3558031376,
      3825289335,
      3576070115,
      76783657,
      2887974933,
      1964180115,
      2281897958,
      143115659,
      544589235,
      76783585,
      2565931045,
      546817971,
      3246670724,
      3456862210,
      2688094311,
      141020683,
      545148467,
      929283,
      137873035,
      544655027,
      1177764500,
      2156011638,
      2532456405,
      1217909779,
      1107354625,
      2281882240,
      2390770176,
      2214823938,
      2820472838,
      2532456417,
      1217909779,
      1107359853,
      2281867904,
      2532458341,
      1217909779,
      235150179,
      3254796928,
      2760083458,
      2832270147,
      2532456261,
      1217909779,
      2189485057,
      2281882112,
      3220014784,
      137873035,
      544655027,
      544622131,
      3297460864,
      3333623911,
      1107304580,
      2281882240,
      137873035,
      544655027,
      544622131,
      3289072260,
      1186140263,
      1115693204,
      2281882112,
      137873035,
      544655027,
      544622131,
      3297460864,
      2259882087,
      1107296388,
      2281867904,
      137873035,
      544655027,
      544622131,
      3289072260,
      112398439,
      2189426836,
      2281882112,
      649281305,
      1107304670,
      2281868928,
      649279273,
      2256543966,
      2281882112,
      54764675,
      143115659,
      544589235,
      3333660641,
      1098915991,
      2281882240,
      54764675,
      143115659,
      544589235,
      3333660641,
      1115693207,
      2281881984,
      2426003,
      3322648817,
      1177749639,
      4094894198,
      1152585719,
      3255050388,
      2256570370,
      2281882112,
      1216861203,
      3558075481,
      3826075799,
      133690387,
      54767107,
      1215812755,
      70500505,
      1311981696,
      2115183044,
      2854485966,
      2751660995,
      1818428547,
      2281836686,
      137873035,
      544655027,
      544622131,
      3289072276,
      912852071,
      168690694,
      2666372837,
      2665586721,
      2666110993,
      2281882132,
      1217909779,
      268705635,
      54765187,
      536343699,
      1613009939,
      2251490314,
      2854436998,
      2751660739,
      1684210819,
      4120054918,
      2254639095,
      2751660212,
      384893827,
      2259862144,
      1308742137,
      106721,
      1216861203,
      1177797637,
      1108353142,
      1220007571,
      1455635,
      14027619,
      272090123,
      1217909907,
      624100506,
      2502303908,
      2281833737,
      137873035,
      544655027,
      544622131,
      3289072260,
      341904487,
      343788545,
      343525377,
      470028899,
      1770312851,
      2687075521,
      1627706515,
      1770312851,
      2281882116,
      1217909779,
      2383668257,
      646120259,
      4120051726,
      3382251511,
      1612027027,
      1217762739,
      3325248128,
      3254788212,
      4127000209,
      1216861203,
      1115736081,
      539166353,
      1977811166,
      1964223268,
      2281897956,
      918627,
      14557219,
      1739425794,
      1216861587,
      2407663001,
      143117835,
      545148467,
      927363,
      267908499,
      1612027027,
      1217762739,
      544523827,
      3263185408,
      4127000209,
      918627,
      14557219,
      1141737474,
      207078539,
      311693923,
      2407679397,
      143115787,
      544624179,
      927363,
      2243862497,
      1221055539,
      1308737553,
      112565,
      144163851,
      873317393,
      640950280,
      1178221612,
      1216863763,
      511566609,
      919139,
      2771623909,
      84484263,
      100354,
      4261972195,
      3303258093,
      3084779022,
      4261970659,
      3220296549,
      4228337123,
      3682189281,
      30885427,
      4228270307,
      157530089,
      1168181774,
      131501954,
      2503903185,
      2281833737,
      351747,
      1410532617,
      3423422718,
      1223578643,
      1410580533,
      3360770254,
      1377427,
      43232291,
      3221718419,
      6165523,
      146032051,
      2241660302,
      1222530067,
      1220433043,
      546579507,
      2351760474,
      2281870626,
      150881459,
      1957920945,
      4120053918,
      2763210759,
      1141579925,
      1144196238,
      3314229364,
      2241008711,
      3784965573,
      2281881604,
      3985970657,
      2281868324,
      1221481491,
      3558077509,
      3826600103,
      3825567757,
      408405003,
      3289977873,
      3289977981,
      3959493753,
      2407679401,
      2407679405,
      2407679409,
      2676114833,
      351747,
      1167394057,
      3312230274,
      2241029533,
      2208976229,
      3221623153,
      2410578858,
      2676114817,
      1679626609,
      490996755,
      2281881634,
      2676114821,
      238851,
      17907842,
      3094511746,
      4026534199,
      51602205,
      1864213187,
      2865696531,
      135489565,
      2290316232,
      2768438355,
      2390950851,
      251528259,
      67348227,
      2921562242,
      2191721123,
      2686649619,
      3558016227,
      2183332350,
      3221619843,
      2156051058,
      4236312851,
      3257843754,
      3325477938,
      3393112122,
      3460746306,
      3524972566,
      3597849630,
      3665483894,
      1157791874,
      1176651154,
      1195525810,
      1214400466,
      1384270066,
      1403147026,
      1589796402,
      18046802,
      2156004225,
      3221065730,
      2281869314,
      16249875,
      56837257,
      3072131220,
      1212667411,
      2676114869,
      1141606402,
      1177750670,
      1989353588,
      383848446,
      33998435,
      385469073,
      384420505,
      384945793,
      3071394449,
      2281882132,
      54764547,
      2751701041,
      2685994115,
      73630723,
      2281882112,
      4103291905,
      3231252502,
      74679299,
      4650131,
      615773429,
      898826247,
      2796748823,
      3583189172,
      2763194878,
      3333628088,
      116531350,
      3086584917,
      16249875,
      544490547,
      1989361664,
      383848446,
      33998435,
      385469057,
      384420497,
      384944793,
      3177301641,
      2854459505,
      2281833091,
      75736099,
      1980991490,
      1169489940,
      2281873282,
      4650131,
      1460925677,
      1166344676,
      1088784179,
      3415699,
      1238653075,
      1141606402,
      342953038,
      1667449997,
      3181445268,
      70748162,
      73662368,
      2416050372,
      1170049026,
      1141022594,
      2214723857,
      150881331,
      3917477047,
      2549384339,
      9704803,
      847250707,
      1144227842,
      1418922238,
      4103274884,
      3297971908,
      3900772036,
      289686667,
      3768128757,
      2394576765,
      95913986,
      2349723727,
      3759243329,
      3178080405,
      79921955,
      805597299,
      1618207257,
      2156015620,
      1960060933,
      1946842324,
      1948152856,
      1947235398,
      1952609374,
      2026927228,
      1981183748,
      2084076702,
      2083552366,
      2036888810,
      1995209892,
      95364,
      206029835,
      4291136445,
      538191027,
      341410972,
      134502755,
      540247938,
      2281832448,
      12821507,
      3084715073,
      273678451,
      540248066,
      2281832464,
      210650507,
      544589235,
      268334099,
      142885939,
      1221481619,
      1222532627,
      163902643,
      3246431301,
      2751694850,
      2224947203,
      1171358626,
      3222290576,
      68224145,
      4194113021,
      2169145346,
      87138453,
      238595,
      1074758839,
      33818003,
      3234873360,
      1843594257,
      2281897652,
      85157137,
      2281859589,
      1074659639,
      545325331,
      1074659767,
      662798739,
      2231283429,
      2692451,
      2701347073,
      1166607171,
      2216599426,
      1078738952,
      1146373136,
      3221788546,
      1166905254,
      358850434,
      154599433,
      2169171968,
      58958851,
      19162211,
      3771723887,
      4293162259,
      2793637890,
      2511733955,
      2257807005,
      2173443622,
      550872499,
      87524738,
      275988480,
      2169355781,
      809832563,
      2266543577,
      687047466,
      137883968,
      2523086862,
      1199767560,
      1431385064,
      127125457,
      2276659520,
      3095266040,
      2554229113,
      554181763,
      1490864297,
      129483454,
      3300851616,
      289408915,
      49842355,
      70753145,
      3357163534,
      3425880622,
      3334131254,
      16845075,
      2487641505,
      2241021505,
      2232077349,
      556017699,
      1738616305,
      3423065987,
      2236253578,
      15800099,
      673395097,
      1631920276,
      621002366,
      3306233992,
      662949034,
      2544509128,
      137869141,
      135479310,
      2554204168,
      1074660663,
      85183682,
      3085246597,
      2416083074,
      872452211,
      874520819,
      134273635,
      3263041889,
      757676453,
      1334983001,
      552796449,
      7549952,
      2260152352,
      2257780736,
      2276117830,
      370384937,
      649289766,
      2257068246,
      2259730709,
      2565015185,
      4147379879,
      3613720773,
      1612125971,
      372481909,
      101056742,
      1613108755,
      550905139,
      2189852802,
      2231908297,
      102204034,
      1242038272,
      1179667020,
      2105443842,
      2888171520,
      2167834930,
      1074660663,
      847250835,
      1704797593,
      1617266067,
      623461953,
      3376728320,
      2686032130,
      1051033906,
      273678451,
      1367719925,
      1696420101,
      1510278419,
      810881139,
      678774021,
      4047512947,
      87548201,
      18038798,
      93528261,
      621872448,
      35990051,
      2241029517,
      3708581397,
      101934621,
      3713034310,
      2241029537,
      3188050981,
      540262256,
      1261174784,
      3705865722,
      3412655621,
      1056819,
      121079682,
      1349767168,
      1328332547,
      100551468,
      4261793251,
      2274584477,
      1157721511,
      93536217,
      4126015477,
      275986425,
      937504853,
      936476970,
      2274584477,
      1064660231,
      1349747754,
      2483207936,
      540260245,
      1260912640,
      1558381950,
      1328086533,
      2156059989,
      2215295058,
      2167325073,
      1406483,
      15200817,
      2166489093,
      114258,
      4293199123,
      4261764835,
      1199931522,
      16086835,
      112706309,
      2257797134,
      661856454,
      3273257280,
      289834643,
      3264759553,
      325305048,
      2156003573,
      3699373935,
      6337,
      84509980,
      10998803,
      543433907,
      4128474244,
      2223112311,
      129433600,
      84824080,
      134711187,
      2503917977,
      85033090,
      3094527981,
      43337603,
      38078739,
      2167992205,
      15009715,
      6800515,
      1199670314,
      1166142209,
      938574088,
      547661107,
      2682357020,
      49546275,
      33838979,
      1343227703,
      2545550490,
      3495729062,
      77809541,
      2236220148,
      3094527602,
      328739,
      9783171,
      3954803754,
      1074128787,
      4474627,
      884178988,
      2526216416,
      1192427765,
      79036439,
      2362802184,
      14942755,
      1224969437,
      1065681012,
      547956019,
      2365889769,
      5523331,
      44242941,
      1213726964,
      402474844,
      33817763,
      2153563996,
      1226033033,
      61014041,
      3195142436,
      1074128787,
      684169107,
      328867,
      1230813013,
      2342012677,
      1138517785,
      1934034707,
      552052659,
      2273871274,
      2267720829,
      805598707,
      4047513203,
      289408915,
      49678259,
      1074661047,
      2529056081,
      554083971,
      112714397,
      2257797134,
      2545295494,
      468995,
      4663427,
      1137984392,
      17276963,
      18326051,
      3277112072,
      3859891457,
      1074661303,
      2401453829,
      2423468775,
      2156015621,
      533943,
      536872247,
      785496130,
      1074660663,
      184550803,
      663029011,
      2250909401,
      2274584341,
      118685697,
      3755512839,
      389506465,
      3688386576,
      3408233875,
      3305572115,
      99603,
      149400611,
      867026872,
      2430867,
      1074599735,
      3273394069,
      1074595895,
      3935930166,
      112714517,
      1117274125,
      4285893385,
      1074599735,
      2156053276,
      534659,
      1074328339,
      33751651,
      2686050169,
      534659,
      16290579,
      4228073955,
      8923267,
      2344449,
      100991254,
      3082884989,
      3271804289,
      92602373,
      6824483,
      3217626877,
      2217392226,
      3280816220,
      3482929116,
      5522563,
      1199819905,
      3951624324,
      3414261820,
      905020706,
      5523331,
      4271345891,
      93568610,
      2233598976,
      3217634729,
      1229240434,
      2149827753,
      2217345028,
      2164009553,
      1224994717,
      107151396,
      1166213129,
      2233598596,
      77804829,
      2161902084,
      2158216069,
      1199767556,
      1174601812,
      402456676,
      15991459,
      2244640776,
      1459731,
      2857482866,
      3128067362,
      3195189057,
      172066707,
      1201453206,
      2539881514,
      129437879,
      2273529872,
      1091061767,
      510563,
      380847741,
      121055472,
      1751371776,
      3474195190,
      1280067904,
      21244163,
      4294280339,
      2041807164,
      3481600153,
      626019,
      38021379,
      2705283,
      2236278701,
      2225748921,
      3478429817,
      1276952529,
      12126003,
      15201379,
      1093109171,
      1411177969,
      552699816,
      1157749105,
      3324952214,
      1276918557,
      67701011,
      1169328682,
      49898083,
      3767635197,
      2489549998,
      1342701577,
      1342712889,
      664963,
      4867587,
      720999758,
      3083437478,
      67732627,
      11842739,
      2364347645,
      2236268521,
      1213741533,
      402476124,
      93539348,
      2225734663,
      101945337,
      4100129792,
      2251489462,
      2183348454,
      1342963908,
      1082693054,
      3338871365,
      1213988932,
      3361511354,
      2273858588,
      129441961,
      2273529872,
      3395504135,
      1182597127,
      686823091,
      3489662775,
      16148067,
      2236273428,
      3078960453,
      3219510100,
      688101881,
      129434565,
      3712810912,
      1560569249,
      3408233875,
      4042251548,
      774106319,
      3691250468,
      3330522933,
      2274560513,
      2267676673,
      14124339,
      3243294988,
      3175974330,
      8734339,
      1230013866,
      1243408009,
      2182932373,
      1191569285,
      1199671928,
      3330394588,
      3327969820,
      1174962306,
      3083976977,
      3348712860,
      2888026588,
      2344091653,
      3151856942,
      3093463170,
      172066707,
      1134347553,
      552944947,
      1199784192,
      126156884,
      15991459,
      3769714756,
      8669059,
      2148068229,
      3843129388,
      2408400777,
      1343301431,
      1056036668,
      2543010076,
      3239848119,
      69420937,
      1281097972,
      2233651073,
      2273491554,
      3082896320,
      2506311429,
      1200160999,
      15991843,
      2157756002,
      1199949697,
      3218966748,
      12845859,
      3281616956,
      3281601756,
      831882530,
      4092428540,
      402475164,
      2233649308,
      3208493666,
      127121554,
      79103232,
      2802012177,
      2149779844,
      2274560753,
      1540620289,
      148349475,
      476268481,
      1285554935,
      1343306295,
      2149835777,
      3197241857,
      1611928851,
      681580851,
      1167281392,
      1983119349,
      740491465,
      909313322,
      2307195072,
      925204741,
      1092908083,
      1737867217,
      2542249347,
      83985683,
      3084989297,
      2232649130,
      1177619009,
      2520155818,
      14018355,
      3809315597,
      4167243381,
      1100480710,
      93438616,
      3974301329,
      101580486,
      13039715,
      2325250456,
      109380997,
      4274449635,
      2251194498,
      2259305857,
      4145255990,
      3809280054,
      4200797813,
      4122149062,
      3316844725,
      3263957173,
      4007855761,
      101580486,
      13039203,
      109415052,
      4274450147,
      1467842690,
      2156053144,
      469763511,
      86083848,
      4273303267,
      369131650,
      3343201315,
      1229320519,
      3920922964,
      369149116,
      3527750691,
      1162211655,
      1169442117,
      17733,
      348755,
      415349789,
      1528647,
      2176841583,
      2115307969,
      1065811,
      1347190325,
      4151246855,
      247038111,
      1527879,
      4293916527,
      2116881101,
      1524295,
      4281333615,
      2118978437,
      1524038,
      4268750703,
      2116357061,
      1524306,
      4256167791,
      2118452593,
      1524047,
      4243584879,
      2117929401,
      476745,
      4231001967,
      1095896093,
      4151246855,
      211942287,
      481349,
      4210030447,
      1163005285,
      4151246855,
      219019855,
      479314,
      4189058927,
      1128664273,
      4151246855,
      923924751,
      481347,
      4168087407,
      1297614065,
      4151246855,
      83228623,
      1527622,
      4147115887,
      2115831523,
      475986,
      4134532975,
      1112935265,
      64290820,
      282707,
      1111556961,
      4151246855,
      240514319,
      475717,
      4100978543,
      1229131677,
      4151246855,
      252834767,
      480583,
      4080007023,
      1397952215,
      3029663745,
      4215367,
      1414561264,
      1186725952,
      4212312,
      1145456324,
      1186988096,
      0,
      825107194,
      2094295596,
      1975678462,
      2222977135,
      3917474175,
      3341876758,
      1342236973,
      245363215,
      3128424440,
      3917474175,
      3759884028,
      3917474175,
      3759621884,
      3917474175,
      3759359740,
      3917474175,
      3759097596,
      3917474175,
      3758835452,
      3917474175,
      3758573308,
      3917474175,
      3758311164,
      3917474175,
      3892266748,
      119078536,
      4071601410,
      3954970176,
      4262857742,
      4174243632,
      3932151808,
      4055633116,
      3524792072,
      3763140831,
      3758946334,
      1309600350,
      251850782,
      3932147985,
      4265618958,
      4064601872,
      4055658184,
      3523612424,
      3223124030,
      235926031,
      121175720,
      537216864,
      537190400,
      3904717376,
      1181892610,
      1190413939,
      2348872590,
      389086726,
      1198802545,
      1074660336,
      1174779383,
      1175864847,
      4263069212,
      2466330422,
      2466259712,
      587330501,
      4089457410,
      3509010434,
      4068539056,
      4085578420,
      156961106,
      3508486810,
      3206035458,
      1174478849,
      4229625851,
      2976663042,
      1176520299,
      4160243249,
      2600532577,
      721438212,
      2600590084,
      926350857,
      3186667523,
      3997211392,
      1176712976,
      1178158642,
      4160243240,
      3891330006,
      323695,
      3037194221,
      926678554,
      587240193,
      314830927,
      553751296,
      4160243307,
      2583755327,
      704660995,
      3997227527,
      4160235280,
      503578159,
      4033855416,
      2583757577,
      658243082,
      2953004568,
      4211406941,
      118947461,
      303100480,
      1788431107,
      3506192913,
      4272251546,
      1198524214,
      1074921724,
      3210748676,
      4262966640,
      3032508208,
      4092544620,
      2971239690,
      4085655040,
      1183680522,
      120651432,
      4085598080,
      1185253386,
      1081927869,
      119074432,
      657522183,
      4004005744,
      1140918076,
      2282419072,
      1241990797,
      2290676610,
      272692804,
      831277317,
      390176e4,
      1611276280,
      121499304,
      18180,
      1343229952,
      3758157064
    ]);
  }
});

// node_modules/rp2350js/dist/cjs/bootroms/index.js
var require_bootroms = __commonJS({
  "node_modules/rp2350js/dist/cjs/bootroms/index.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.bootrom_rp2350_A2 = exports2.bootromB1 = void 0;
    var bootrom_rp2040_b1_1 = require_bootrom_rp2040_b1();
    Object.defineProperty(exports2, "bootromB1", { enumerable: true, get: function() {
      return bootrom_rp2040_b1_1.bootromB1;
    } });
    var bootrom_rp2350_a2_1 = require_bootrom_rp2350_a2();
    Object.defineProperty(exports2, "bootrom_rp2350_A2", { enumerable: true, get: function() {
      return bootrom_rp2350_a2_1.bootrom_rp2350_A2;
    } });
  }
});

// node_modules/uf2/dist/cjs/uf2families.js
var require_uf2families = __commonJS({
  "node_modules/uf2/dist/cjs/uf2families.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.uf2Families = void 0;
    exports2.uf2Families = [
      {
        id: 374814231,
        shortName: "ATMEGA32",
        description: "Microchip (Atmel) ATmega32"
      },
      {
        id: 407992330,
        shortName: "SAML21",
        description: "Microchip (Atmel) SAML21"
      },
      {
        id: 458716255,
        shortName: "NRF52",
        description: "Nordic NRF52"
      },
      {
        id: 475996592,
        shortName: "ESP32",
        description: "ESP32"
      },
      {
        id: 505365293,
        shortName: "STM32L1",
        description: "ST STM32L1xx"
      },
      {
        id: 539900561,
        shortName: "STM32L0",
        description: "ST STM32L0xx"
      },
      {
        id: 558239728,
        shortName: "STM32WL",
        description: "ST STM32WLxx"
      },
      {
        id: 716994540,
        shortName: "LPC55",
        description: "NXP LPC55xx"
      },
      {
        id: 806311475,
        shortName: "STM32G0",
        description: "ST STM32G0xx"
      },
      {
        id: 835856582,
        shortName: "GD32F350",
        description: "GD32F350"
      },
      {
        id: 69471199,
        shortName: "STM32L5",
        description: "ST STM32L5xx"
      },
      {
        id: 1282483210,
        shortName: "STM32G4",
        description: "ST STM32G4xx"
      },
      {
        id: 1337120189,
        shortName: "MIMXRT10XX",
        description: "NXP i.MX RT10XX"
      },
      {
        id: 1404571392,
        shortName: "STM32F7",
        description: "ST STM32F7xx"
      },
      {
        id: 1427194976,
        shortName: "SAMD51",
        description: "Microchip (Atmel) SAMD51"
      },
      {
        id: 1467308631,
        shortName: "STM32F4",
        description: "ST STM32F4xx"
      },
      {
        id: 1511523995,
        shortName: "FX2",
        description: "Cypress FX2"
      },
      {
        id: 1561987630,
        shortName: "STM32F2",
        description: "ST STM32F2xx"
      },
      {
        id: 1591873650,
        shortName: "STM32F1",
        description: "ST STM32F103"
      },
      {
        id: 1646171002,
        shortName: "NRF52833",
        description: "Nordic NRF52833"
      },
      {
        id: 1685595318,
        shortName: "STM32F0",
        description: "ST STM32F0xx"
      },
      {
        id: 1760373640,
        shortName: "SAMD21",
        description: "Microchip (Atmel) SAMD21"
      },
      {
        id: 1803837832,
        shortName: "STM32F3",
        description: "ST STM32F3xx"
      },
      {
        id: 1829315322,
        shortName: "STM32F407",
        description: "ST STM32F407"
      },
      {
        id: 1840668802,
        shortName: "STM32H7",
        description: "ST STM32H7xx"
      },
      {
        id: 1892771411,
        shortName: "STM32WB",
        description: "ST STM32WBxx"
      },
      {
        id: 2125160941,
        shortName: "ESP8266",
        description: "ESP8266"
      },
      {
        id: 2139350931,
        shortName: "KL32L2",
        description: "NXP KL32L2x"
      },
      {
        id: 2410701054,
        shortName: "STM32F407VG",
        description: "ST STM32F407VG"
      },
      {
        id: 2913282112,
        shortName: "NRF52840",
        description: "Nordic NRF52840"
      },
      {
        id: 3218951918,
        shortName: "ESP32S2",
        description: "ESP32-S2"
      },
      {
        id: 3296614247,
        shortName: "ESP32S3",
        description: "ESP32-S3"
      },
      {
        id: 3559628908,
        shortName: "ESP32C3",
        description: "ESP32-C3"
      },
      {
        id: 730387100,
        shortName: "ESP32C2",
        description: "ESP32-C2"
      },
      {
        id: 858203894,
        shortName: "ESP32H2",
        description: "ESP32-H2"
      },
      {
        id: 3834380118,
        shortName: "RP2040",
        description: "Raspberry Pi RP2040"
      },
      {
        id: 16738585,
        shortName: "STM32L4",
        description: "ST STM32L4xx"
      },
      {
        id: 2599435827,
        shortName: "GD32VF103",
        description: "GigaDevice GD32VF103"
      },
      {
        id: 1332399698,
        shortName: "CSK4",
        description: "LISTENAI CSK300x/400x"
      },
      {
        id: 1853049e3,
        shortName: "CSK6",
        description: "LISTENAI CSK60xx"
      },
      {
        id: 299792458,
        shortName: "M0SENSE",
        description: "M0SENSE BL702"
      }
    ];
  }
});

// node_modules/uf2/dist/cjs/uf2.js
var require_uf2 = __commonJS({
  "node_modules/uf2/dist/cjs/uf2.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.encodeBlock = exports2.decodeBlock = exports2.isUF2Block = exports2.UF2EncodeError = exports2.UF2DecodeError = exports2.familyID = exports2.familyMap = exports2.UF2Flags = exports2.maxPayloadSize = exports2.blockSize = exports2.magicValues = exports2.uf2Families = void 0;
    var uf2families_1 = require_uf2families();
    Object.defineProperty(exports2, "uf2Families", { enumerable: true, get: function() {
      return uf2families_1.uf2Families;
    } });
    exports2.magicValues = [
      { offset: 0, value: 171066965 },
      { offset: 4, value: 2656915799 },
      { offset: 508, value: 179400496 }
    ];
    exports2.blockSize = 512;
    exports2.maxPayloadSize = 476;
    exports2.UF2Flags = {
      notMainFlash: 1,
      fileContainer: 4096,
      familyIDPresent: 8192,
      md5ChecksumPresent: 16384,
      extensionTagsPresent: 32768
    };
    exports2.familyMap = new Map(uf2families_1.uf2Families.map((f) => [f.id, f.description]));
    function familyID(familyName) {
      for (const [id, name] of exports2.familyMap.entries()) {
        if (name === familyName) {
          return id;
        }
      }
      return null;
    }
    exports2.familyID = familyID;
    var UF2DecodeError = class extends Error {
    };
    exports2.UF2DecodeError = UF2DecodeError;
    var UF2EncodeError = class extends Error {
    };
    exports2.UF2EncodeError = UF2EncodeError;
    function isUF2Block(data) {
      const dataView = new DataView(data.buffer);
      if (data.length !== exports2.blockSize) {
        return false;
      }
      for (let { offset, value } of exports2.magicValues) {
        if (dataView.getUint32(offset, true) !== value) {
          return false;
        }
      }
      return true;
    }
    exports2.isUF2Block = isUF2Block;
    function decodeBlock(data) {
      if (data.length !== exports2.blockSize) {
        throw new UF2DecodeError(`Invalid UF2 block size. Block size must be exactly ${exports2.blockSize} bytes.`);
      }
      const dataView = new DataView(data.buffer, data.byteOffset);
      for (let { offset, value } of exports2.magicValues) {
        const actual = dataView.getUint32(offset, true);
        if (actual !== value) {
          throw new UF2DecodeError(`Invalid magic value at offset ${offset}: expected 0x${value.toString(16)}, but found 0x${actual.toString(16)}.`);
        }
      }
      const flags = dataView.getUint32(8, true);
      const flashAddress = dataView.getUint32(12, true);
      const payloadSize = dataView.getUint32(16, true);
      const blockNumber = dataView.getUint32(20, true);
      const totalBlocks = dataView.getUint32(24, true);
      const boardFamily = dataView.getUint32(28, true);
      if (payloadSize > exports2.maxPayloadSize) {
        throw new UF2DecodeError(`Invalid payload size ${payloadSize}. Should be ${exports2.maxPayloadSize} bytes or less.`);
      }
      return {
        flags,
        flashAddress,
        payload: data.slice(32, 32 + payloadSize),
        blockNumber,
        totalBlocks,
        boardFamily
      };
    }
    exports2.decodeBlock = decodeBlock;
    function encodeBlock(blockData, target = new Uint8Array(exports2.blockSize), targetOffset = 0) {
      if (target.length < targetOffset + exports2.blockSize) {
        throw new UF2EncodeError(`Can't encode block: target array is too small`);
      }
      if (blockData.payload.length > exports2.maxPayloadSize) {
        throw new UF2EncodeError(`Block payload too big; must be ${exports2.maxPayloadSize} bytes or less.`);
      }
      target.fill(0, targetOffset, targetOffset + exports2.blockSize);
      const dataView = new DataView(target.buffer, target.byteOffset + targetOffset);
      for (let { offset, value } of exports2.magicValues) {
        dataView.setUint32(offset, value, true);
      }
      dataView.setUint32(8, blockData.flags, true);
      dataView.setUint32(12, blockData.flashAddress, true);
      dataView.setUint32(16, blockData.payload.length, true);
      dataView.setUint32(20, blockData.blockNumber, true);
      dataView.setUint32(24, blockData.totalBlocks, true);
      dataView.setUint32(28, blockData.boardFamily, true);
      target.set(blockData.payload, targetOffset + 32);
      return target;
    }
    exports2.encodeBlock = encodeBlock;
  }
});

// node_modules/rp2350js/dist/cjs/utils/load-hex.js
var require_load_hex = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/load-hex.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.loadHex = loadHex;
    function loadHex(source, target, baseAddress = 0) {
      let highAddressBytes = 0;
      for (const line of source.split("\n")) {
        if (line[0] === ":" && line.substring(7, 9) === "04") {
          highAddressBytes = parseInt(line.substring(9, 13), 16);
        }
        if (line[0] === ":" && line.substring(7, 9) === "00") {
          const bytes = parseInt(line.substring(1, 3), 16);
          const addr = (highAddressBytes << 16 | parseInt(line.substring(3, 7), 16)) - baseAddress;
          for (let i = 0; i < bytes; i++) {
            target[addr + i] = parseInt(line.substring(9 + i * 2, 11 + i * 2), 16);
          }
        }
      }
    }
  }
});

// node_modules/rp2350js/dist/cjs/utils/load-firmware.js
var require_load_firmware = __commonJS({
  "node_modules/rp2350js/dist/cjs/utils/load-firmware.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.setupVectoredRamBoot = setupVectoredRamBoot;
    exports2.loadFirmwareFromHex = loadFirmwareFromHex;
    exports2.loadFirmwareFromUF2 = loadFirmwareFromUF2;
    exports2.loadFirmware = loadFirmware;
    var fs_1 = require("fs");
    var uf2_1 = require_uf2();
    var load_hex_1 = require_load_hex();
    var FLASH_START_ADDRESS = 268435456;
    var RAM_START_ADDRESS = 536870912;
    var VECTORED_BOOT_MAGIC = 2953298131;
    var REBOOT_TO_MAGIC_PC = VECTORED_BOOT_MAGIC;
    var NEG_MAGIC = -VECTORED_BOOT_MAGIC >>> 0;
    var BOOT_TYPE_RAM_IMAGE = 3;
    var WATCHDOG_SCRATCH0 = 1074626572;
    function setupVectoredRamBoot(chip, windowBase, windowSize) {
      if (chip.identifier !== "rp2350")
        return;
      const w = (i) => WATCHDOG_SCRATCH0 + i * 4;
      chip.writeUint32(w(2), windowBase >>> 0);
      chip.writeUint32(w(3), windowSize >>> 0);
      chip.writeUint32(w(4), VECTORED_BOOT_MAGIC);
      chip.writeUint32(w(5), (REBOOT_TO_MAGIC_PC ^ NEG_MAGIC) >>> 0);
      chip.writeUint32(w(6), BOOT_TYPE_RAM_IMAGE);
      chip.writeUint32(w(7), REBOOT_TO_MAGIC_PC);
    }
    function inspectHex(hex) {
      let highAddressBytes = 0;
      let useSram = false;
      let loadBase = Infinity;
      for (const line of hex.split("\n")) {
        if (line[0] !== ":")
          continue;
        const recordType = line.substring(7, 9);
        if (recordType === "04") {
          highAddressBytes = parseInt(line.substring(9, 13), 16);
          if (highAddressBytes << 16 >>> 0 >= RAM_START_ADDRESS)
            useSram = true;
        } else if (recordType === "00") {
          const byteCount = parseInt(line.substring(1, 3), 16);
          if (byteCount > 0) {
            const addr = (highAddressBytes << 16 | parseInt(line.substring(3, 7), 16)) >>> 0;
            if (addr < loadBase)
              loadBase = addr;
          }
        } else if (recordType === "01") {
          break;
        }
      }
      if (loadBase === Infinity)
        loadBase = FLASH_START_ADDRESS;
      return { useSram, loadBase };
    }
    function tryLoadDisassembly(path, chip, ext) {
      const disPath = path.replace(new RegExp(`\\.${ext}$`, "i"), ".dis");
      try {
        chip.loadDisassembly((0, fs_1.readFileSync)(disPath, "utf-8"));
      } catch (_a) {
      }
    }
    function loadFirmwareFromHex(chip, hex, path) {
      const { useSram, loadBase } = inspectHex(hex);
      if (useSram) {
        (0, load_hex_1.loadHex)(hex, chip.sram, RAM_START_ADDRESS);
      } else {
        (0, load_hex_1.loadHex)(hex, chip.flash, FLASH_START_ADDRESS);
      }
      if (path)
        tryLoadDisassembly(path, chip, "hex");
      return { format: "hex", useSram, loadBase };
    }
    function loadFirmwareFromUF2(chip, path) {
      const data = (0, fs_1.readFileSync)(path);
      const buffer = new Uint8Array(512);
      let useSram = false;
      let loadBase = Infinity;
      for (let offset = 0; offset + 512 <= data.length; offset += 512) {
        buffer.set(data.subarray(offset, offset + 512));
        const block = (0, uf2_1.decodeBlock)(buffer);
        const { flashAddress, payload } = block;
        if (flashAddress >= RAM_START_ADDRESS) {
          chip.sram.set(payload, flashAddress - RAM_START_ADDRESS);
          useSram = true;
        } else {
          chip.flash.set(payload, flashAddress - FLASH_START_ADDRESS);
        }
        if (flashAddress < loadBase)
          loadBase = flashAddress;
      }
      if (loadBase === Infinity)
        loadBase = FLASH_START_ADDRESS;
      tryLoadDisassembly(path, chip, "uf2");
      return { format: "uf2", useSram, loadBase };
    }
    function loadFirmware(chip, path, options) {
      var _a, _b;
      let result;
      if (/\.uf2$/i.test(path)) {
        result = loadFirmwareFromUF2(chip, path);
      } else {
        result = loadFirmwareFromHex(chip, (0, fs_1.readFileSync)(path, "utf-8"), path);
      }
      const initChip = (_a = options === null || options === void 0 ? void 0 : options.initChip) !== null && _a !== void 0 ? _a : true;
      const entryPc = options === null || options === void 0 ? void 0 : options.entryPc;
      if (!initChip) {
        return result;
      }
      if (entryPc != null) {
        chip.reset();
        const pc = entryPc >>> 0;
        chip.core[0].PC = pc;
        chip.core[1].PC = pc;
        return result;
      }
      if (result.useSram && chip.identifier === "rp2350") {
        setupVectoredRamBoot(chip, result.loadBase, (_b = options === null || options === void 0 ? void 0 : options.ramWindowSize) !== null && _b !== void 0 ? _b : 262144);
      }
      chip.reset();
      return result;
    }
  }
});

// node_modules/rp2350js/dist/cjs/rp2350.js
var require_rp2350 = __commonJS({
  "node_modules/rp2350js/dist/cjs/rp2350.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2350 = exports2.PPB_END_ADDRESS = exports2.PPB_START_ADDRESS = exports2.SIO_START_ADDRESS = exports2.DPRAM_START_ADDRESS = exports2.APB_START_ADDRESS = exports2.RAM_START_ADDRESS = exports2.FLASH_START_ADDRESS = void 0;
    var simulation_clock_1 = require_simulation_clock();
    var cpu_1 = require_cpu();
    var gpio_pin_12 = require_gpio_pin();
    var irq_rp2350_1 = require_irq_rp2350();
    var adc_1 = require_adc();
    var bootram_1 = require_bootram();
    var powman_rp2350_1 = require_powman_rp2350();
    var psm_rp2350_1 = require_psm_rp2350();
    var sha256_rp2350_1 = require_sha256_rp2350();
    var trng_rp2350_1 = require_trng_rp2350();
    var otp_data_rp2350_1 = require_otp_data_rp2350();
    var clocks_1 = require_clocks();
    var dma_rp2350_1 = require_dma_rp2350();
    var i2c_12 = require_i2c();
    var io_rp2350_1 = require_io_rp2350();
    var pads_rp2350_1 = require_pads_rp2350();
    var peripheral_12 = require_peripheral();
    var pio_1 = require_pio();
    var pwm_1 = require_pwm();
    var pll_rp2350_1 = require_pll_rp2350();
    var reset_1 = require_reset();
    var spi_1 = require_spi();
    var syscfg_rp2350_1 = require_syscfg_rp2350();
    var sysinfo_rp2350_1 = require_sysinfo_rp2350();
    var tbman_1 = require_tbman();
    var timer_1 = require_timer();
    var uart_1 = require_uart();
    var usb_12 = require_usb();
    var xip_rp2350_1 = require_xip_rp2350();
    var sio_rp2350_1 = require_sio_rp2350();
    var watchdog_1 = require_watchdog();
    var logging_12 = require_logging();
    var core_12 = require_core();
    var ppb_rp2350_12 = require_ppb_rp2350();
    var bootroms_1 = require_bootroms();
    var load_firmware_1 = require_load_firmware();
    exports2.FLASH_START_ADDRESS = 268435456;
    exports2.RAM_START_ADDRESS = 536870912;
    exports2.APB_START_ADDRESS = 1073741824;
    exports2.DPRAM_START_ADDRESS = 1343225856;
    exports2.SIO_START_ADDRESS = 3489660928;
    exports2.PPB_START_ADDRESS = 3758096384;
    exports2.PPB_END_ADDRESS = 3774873600;
    var LOG_NAME = "RP2350";
    var KB = 1024;
    var MB = 1024 * KB;
    var MHz = 1e6;
    var FLASH_SIZE = 16 * MB;
    var RP2350 = class {
      /** RISC-V core 0 (only valid when coreArch === 'riscv'). */
      get riscvCore0() {
        return this.core[0];
      }
      /** RISC-V core 1 (only valid when coreArch === 'riscv'). */
      get riscvCore1() {
        return this.core[1];
      }
      /** ARM Cortex-M33 core 0 (only valid when coreArch === 'arm'). */
      get armCore0() {
        return this.core[0];
      }
      /** ARM Cortex-M33 core 1 (only valid when coreArch === 'arm'). */
      get armCore1() {
        return this.core[1];
      }
      // Back-compat accessors (only valid when coreArch === 'riscv') ----------------
      get core0() {
        return this.core[0];
      }
      get core1() {
        return this.core[1];
      }
      constructor(options = {}) {
        var _a;
        this.bootrom = new Uint32Array((32 >>> 2) * KB);
        this.bootromBytes = this.bootrom.length * 4;
        this.sram = new Uint8Array((256 * 2 + 8) * KB);
        this.sram32 = new Uint32Array(this.sram.buffer);
        this.sram16 = new Uint16Array(this.sram.buffer);
        this.flash = new Uint8Array(FLASH_SIZE);
        this.flash16 = new Uint16Array(this.flash.buffer);
        this.flash32 = new Uint32Array(this.flash.buffer);
        this.usbDPRAM = new Uint8Array(4 * KB);
        this.usbDPRAMView = new DataView(this.usbDPRAM.buffer);
        this.identifier = "rp2350";
        this.clock = new simulation_clock_1.SimulationClock();
        this.clkSys = 125 * MHz;
        this.clkPeri = 125 * MHz;
        this.sio = new sio_rp2350_1.RPSIO(this, irq_rp2350_1.IRQ.SIO_IRQ_FIFO, irq_rp2350_1.IRQ.SIO_IRQ_FIFO, irq_rp2350_1.IRQ.SIO_IRQ_MTIMECMP);
        this.otp = new otp_data_rp2350_1.RP2350OTP(this, "OTP_BASE");
        this.watchdog = new watchdog_1.RPWatchdog(this, "WATCHDOG_BASE");
        this.uart = [
          new uart_1.RPUART(this, "UART0", irq_rp2350_1.IRQ.UART0_IRQ, {
            rx: dma_rp2350_1.DREQChannel.DREQ_UART0_RX,
            tx: dma_rp2350_1.DREQChannel.DREQ_UART0_TX
          }),
          new uart_1.RPUART(this, "UART1", irq_rp2350_1.IRQ.UART1_IRQ, {
            rx: dma_rp2350_1.DREQChannel.DREQ_UART1_RX,
            tx: dma_rp2350_1.DREQChannel.DREQ_UART1_TX
          })
        ];
        this.i2c = [new i2c_12.RPI2C(this, "I2C0", irq_rp2350_1.IRQ.I2C0_IRQ), new i2c_12.RPI2C(this, "I2C1", irq_rp2350_1.IRQ.I2C1_IRQ)];
        this.pwm = new pwm_1.RPPWM(this, "PWM_BASE", irq_rp2350_1.IRQ.PWM_IRQ_WRAP_0, dma_rp2350_1.DREQChannel.DREQ_PWM_WRAP0);
        this.adc = new adc_1.RPADC(this, "ADC", irq_rp2350_1.IRQ.ADC_IRQ_FIFO, dma_rp2350_1.DREQChannel.DREQ_ADC);
        this.gpio = Array(48).fill(0).map((v, i) => new gpio_pin_12.GPIOPin(this, i));
        this.qspi = [
          new gpio_pin_12.GPIOPin(this, 0, "SCLK"),
          new gpio_pin_12.GPIOPin(this, 1, "SS"),
          new gpio_pin_12.GPIOPin(this, 2, "SD0"),
          new gpio_pin_12.GPIOPin(this, 3, "SD1"),
          new gpio_pin_12.GPIOPin(this, 4, "SD2"),
          new gpio_pin_12.GPIOPin(this, 5, "SD3")
        ];
        this.dma = new dma_rp2350_1.RPDMA(this, "DMA", irq_rp2350_1.IRQ.DMA_IRQ_0);
        this.pio = [
          new pio_1.RPPIO(this, "PIO0", irq_rp2350_1.IRQ.PIO0_IRQ_0, 0, dma_rp2350_1.DREQChannel.DREQ_PIO0_RX0, dma_rp2350_1.DREQChannel.DREQ_PIO0_TX0),
          new pio_1.RPPIO(this, "PIO1", irq_rp2350_1.IRQ.PIO1_IRQ_0, 1, dma_rp2350_1.DREQChannel.DREQ_PIO1_RX0, dma_rp2350_1.DREQChannel.DREQ_PIO1_TX0),
          new pio_1.RPPIO(this, "PIO2", irq_rp2350_1.IRQ.PIO2_IRQ_0, 2, dma_rp2350_1.DREQChannel.DREQ_PIO2_RX0, dma_rp2350_1.DREQChannel.DREQ_PIO2_TX0)
        ];
        this.usbCtrl = new usb_12.RPUSBController(this, "USB", irq_rp2350_1.IRQ.USBCTRL_IRQ);
        this.spi = [
          new spi_1.RPSPI(this, "SPI0", irq_rp2350_1.IRQ.SPI0_IRQ, {
            rx: dma_rp2350_1.DREQChannel.DREQ_SPI0_RX,
            tx: dma_rp2350_1.DREQChannel.DREQ_SPI0_TX
          }),
          new spi_1.RPSPI(this, "SPI1", irq_rp2350_1.IRQ.SPI1_IRQ, {
            rx: dma_rp2350_1.DREQChannel.DREQ_SPI1_RX,
            tx: dma_rp2350_1.DREQChannel.DREQ_SPI1_TX
          })
        ];
        this.logger = new logging_12.ConsoleLogger(logging_12.LogLevel.Debug, true);
        this.peripherals = {
          262144: new sysinfo_rp2350_1.RP2350SysInfo(this, "SYSINFO_BASE"),
          262152: new syscfg_rp2350_1.RP2350SysCfg(this, "SYSCFG"),
          262160: new clocks_1.RPClocks(this, "CLOCKS_BASE"),
          262168: new psm_rp2350_1.RP2350PSM(this, "PSM_BASE"),
          262176: new reset_1.RPReset(this, "RESETS_BASE"),
          262184: new io_rp2350_1.RPIO(this, "IO_BANK0_BASE"),
          262192: new peripheral_12.UnimplementedPeripheral(this, "IO_QSPI_BASE"),
          262200: new pads_rp2350_1.RPPADS(this, "PADS_BANK0_BASE", "bank0"),
          262208: new pads_rp2350_1.RPPADS(this, "PADS_QSPI_BASE", "qspi"),
          262216: new peripheral_12.UnimplementedPeripheral(this, "XOSC_BASE"),
          262224: new pll_rp2350_1.RP2350PLL(this, "PLL_SYS_BASE"),
          262232: new peripheral_12.UnimplementedPeripheral(this, "PLL_USB_BASE"),
          262240: new peripheral_12.UnimplementedPeripheral(this, "ACCESSCTRL_BASE"),
          262248: new peripheral_12.UnimplementedPeripheral(this, "BUSCTRL_BASE"),
          //TODO new RPBUSCTRL(this, 'BUSCTRL_BASE'),
          262256: this.uart[0],
          262264: this.uart[1],
          262272: this.spi[0],
          262280: this.spi[1],
          262288: this.i2c[0],
          262296: this.i2c[1],
          262304: this.adc,
          262312: this.pwm,
          262320: new timer_1.RPTimer(this, "TIMER0_BASE", irq_rp2350_1.IRQ.TIMER0_IRQ_0),
          262328: new timer_1.RPTimer(this, "TIMER1_BASE", irq_rp2350_1.IRQ.TIMER1_IRQ_0),
          262336: new peripheral_12.UnimplementedPeripheral(this, "HSTX_CTRL_BASE"),
          262344: new peripheral_12.UnimplementedPeripheral(this, "XIP_CTRL_BASE"),
          262352: new xip_rp2350_1.RPXIPQMI(this, "XIP_QMI_BASE"),
          262360: this.watchdog,
          262364: this.watchdog,
          //0x400xx: new RP2040RTC(this, 'RTC_BASE'),
          262368: new bootram_1.RPBootRAM(this, "BOOTRAM_BASE"),
          262376: new peripheral_12.UnimplementedPeripheral(this, "ROSC_BASE"),
          262384: new trng_rp2350_1.RP2350TRNG(this, "TRNG_BASE"),
          262392: new sha256_rp2350_1.RP2350SHA256(this, "SHA256_BASE"),
          262400: new powman_rp2350_1.RP2350POWMAN(this, "POWMAN_BASE"),
          262408: new peripheral_12.UnimplementedPeripheral(this, "TICKS_BASE"),
          262432: this.otp,
          // OTP_DATA window (16KB at 0x40130000). Spans 4 x 16KB APB blocks.
          262448: new otp_data_rp2350_1.RP2350OTPData(this, "OTP_DATA", this.otp),
          262452: new otp_data_rp2350_1.RP2350OTPData(this, "OTP_DATA", this.otp),
          262456: new otp_data_rp2350_1.RP2350OTPData(this, "OTP_DATA", this.otp),
          262460: new otp_data_rp2350_1.RP2350OTPData(this, "OTP_DATA", this.otp),
          262496: new tbman_1.RPTBMAN(this, "TBMAN_BASE"),
          327680: this.dma,
          327952: this.usbCtrl,
          328192: this.pio[0],
          328448: this.pio[1],
          328704: this.pio[2]
        };
        this.onTrace = (coreNumber, pc, tag) => {
        };
        this.currentCore = 0;
        this.disassembly = "";
        this.coreArch = (_a = options.coreArch) !== null && _a !== void 0 ? _a : "riscv";
        if (this.coreArch === "arm") {
          this.core = [new core_12.CortexM33Core(this, "ARMCore0", 0), new core_12.CortexM33Core(this, "ARMCore1", 1)];
          this.ppb = new ppb_rp2350_12.RPPPB2350(this, "PPB");
        } else {
          this.core = [new cpu_1.CPU(this, "RISCVCore0", 0), new cpu_1.CPU(this, "RISCVCore1", 1)];
        }
        const archsel = this.coreArch === "riscv" ? 3 : 0;
        this.otp.writeUint32(344, archsel);
        this.otp.writeUint32(348, archsel);
        this.bootrom.set(bootroms_1.bootrom_rp2350_A2);
        this.flash.fill(255);
        this.reset();
        this.core[0].otherCore = this.core[1];
        this.core[1].otherCore = this.core[0];
        this.qspi[1].padValue = 86;
        this.qspi[1].setInputValue(true);
        this.watchdog.onWatchdogTrigger = () => {
          this.logger.warn("WATCHDOG", "Watchdog fired \u2014 resetting chip");
          this.reset();
          this.watchdog.reset();
        };
        if (options.loadFirmware) {
          this.loadFirmware(options.loadFirmware);
        }
      }
      loadBootrom(bootromData) {
        this.bootrom.set(bootromData);
        this.reset();
      }
      loadDisassembly(dis) {
        this.disassembly = dis;
      }
      /**
       * Load firmware from a HEX or UF2 file, then (by default) re-initialise
       * the chip so the cores start ready to boot the loaded image.
       *
       * For SRAM images, watchdog scratch[4..7] is set up as a vectored-boot
       * handshake so the bootrom scans the SRAM window for an IMAGE_DEF block
       * and launches the firmware (replicating what nsboot does on real
       * hardware after a UF2 upload). For flash images, the bootrom does its
       * normal flash scan.
       *
       * See `src/utils/load-firmware.ts` for option details (override entry PC,
       * skip chip init, etc.).
       */
      loadFirmware(path, options) {
        return (0, load_firmware_1.loadFirmware)(this, path, options);
      }
      /**
       * @param enableCoprocessors ARM only: when true, sets CPACR to enable full
       * access to all 8 coprocessor slots (CP0-CP11) directly, matching what the
       * real bootrom does during its own boot sequence. Defaults to false (real
       * ARMv8-M reset state: all coprocessors disabled) so that booting *through*
       * the emulated bootrom — which sets CPACR itself — isn't short-circuited.
       * Callers that skip the bootrom (e.g. jumping straight to a firmware reset
       * vector) can pass true to get FPU/DSP access without replicating the
       * bootrom's own CPACR setup.
       */
      reset(enableCoprocessors = false) {
        if (this.coreArch === "arm") {
          for (const c of this.core)
            c.reset(enableCoprocessors);
        } else {
          for (const c of this.core)
            c.reset();
        }
        this.pwm.reset();
      }
      readUint32(address) {
        var _a, _b;
        address = address >>> 0;
        if (address & 3) {
          const pc = (_a = this.core[this.currentCore]) === null || _a === void 0 ? void 0 : _a.PC;
          throw Error(`${LOG_NAME} unaligned word read from address ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`);
        }
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sram32[address - exports2.RAM_START_ADDRESS >>> 2];
        } else if (address >= exports2.SIO_START_ADDRESS && address < exports2.SIO_START_ADDRESS + 268435456) {
          return this.sio.readUint32(address - exports2.SIO_START_ADDRESS, this.currentCore);
        } else if (this.coreArch === "arm" && address >= 3758227456 && address < 3758292992) {
          return this.ppb.readUint32ViaCore(address & 4294836223 & 16777215, this.currentCore);
        } else if (this.coreArch === "arm" && address >= exports2.PPB_START_ADDRESS && address < exports2.PPB_END_ADDRESS) {
          return this.ppb.readUint32ViaCore(address & 16777215, this.currentCore);
        }
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          return peripheral.readUint32(address & 16383);
        }
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
          return this.flash32[(address & FLASH_SIZE - 1) >>> 2];
        } else if (address < this.bootromBytes) {
          return this.bootrom[address >>> 2];
        } else if (address >= exports2.DPRAM_START_ADDRESS && address < exports2.DPRAM_START_ADDRESS + this.usbDPRAM.length) {
          return this.usbDPRAMView.getUint32(address - exports2.DPRAM_START_ADDRESS, true);
        }
        {
          const pc = (_b = this.core[this.currentCore]) === null || _b === void 0 ? void 0 : _b.PC;
          throw Error(`${LOG_NAME} Read from invalid memory address: ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`);
        }
      }
      findPeripheral(address) {
        return this.peripherals[address >>> 14 << 2];
      }
      /** We assume the address is 16-bit aligned */
      readUint16(address) {
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
          return this.flash16[(address & FLASH_SIZE - 1) >>> 1];
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sram16[address - exports2.RAM_START_ADDRESS >>> 1];
        }
        const value = this.readUint32(address & 4294967292);
        return address & 2 ? (value & 4294901760) >>> 16 : value & 65535;
      }
      readUint8(address) {
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
          return this.flash[address & FLASH_SIZE - 1];
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sram[address - exports2.RAM_START_ADDRESS];
        }
        const value = this.readUint16(address & 4294967294);
        return (address & 1 ? (value & 65280) >>> 8 : value & 255) >>> 0;
      }
      writeUint32(address, value) {
        var _a, _b;
        address = address >>> 0;
        if (address & 3) {
          const pc = (_a = this.core[this.currentCore]) === null || _a === void 0 ? void 0 : _a.PC;
          throw Error(`${LOG_NAME} unaligned word write to address ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`);
        }
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sram32[address - exports2.RAM_START_ADDRESS >>> 2] = value;
        } else if (address >= exports2.SIO_START_ADDRESS && address < exports2.SIO_START_ADDRESS + 268435456) {
          this.sio.writeUint32(address - exports2.SIO_START_ADDRESS, value, this.currentCore);
        } else if (this.coreArch === "arm" && address >= 3758227456 && address < 3758292992) {
          this.ppb.writeUint32ViaCore(address & 4294836223 & 16777215, value, this.currentCore);
        } else if (this.coreArch === "arm" && address >= exports2.PPB_START_ADDRESS && address < exports2.PPB_END_ADDRESS) {
          this.ppb.writeUint32ViaCore(address & 16777215, value, this.currentCore);
        } else {
          const peripheral = this.findPeripheral(address);
          if (peripheral) {
            const atomicType = (address & 12288) >> 12;
            const offset = address & 4095;
            peripheral.writeUint32Atomic(offset, value, atomicType);
          } else if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
            return;
          } else if (address < this.bootromBytes) {
            return;
          } else if (address >= exports2.DPRAM_START_ADDRESS && address < exports2.DPRAM_START_ADDRESS + this.usbDPRAM.length) {
            const offset = address - exports2.DPRAM_START_ADDRESS;
            this.usbDPRAMView.setUint32(offset, value, true);
            this.usbCtrl.DPRAMUpdated(offset, value);
          } else {
            const pc = (_b = this.core[this.currentCore]) === null || _b === void 0 ? void 0 : _b.PC;
            throw Error(`${LOG_NAME} Write to invalid memory address: ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`);
          }
        }
      }
      writeUint8(address, value) {
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sram[address - exports2.RAM_START_ADDRESS] = value;
          return;
        }
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
          return;
        }
        const alignedAddress = (address & 4294967292) >>> 0;
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          const shift2 = (address & 3) << 3;
          if (peripheral.byteAddressable) {
            const offset2 = alignedAddress & 16383;
            const originalValue2 = peripheral.readUint32(offset2);
            peripheral.writeUint32(offset2, originalValue2 & ~(255 << shift2) | (value & 255) << shift2);
            return;
          }
          const atomicType = (alignedAddress & 12288) >> 12;
          const offset = alignedAddress & 4095;
          peripheral.writeUint32Atomic(offset, value & 255 | (value & 255) << 8 | (value & 255) << 16 | (value & 255) << 24, atomicType);
          return;
        }
        const shift = (address & 3) << 3;
        const originalValue = this.readUint32(alignedAddress);
        this.writeUint32(alignedAddress, originalValue & ~(255 << shift) | (value & 255) << shift);
      }
      writeUint16(address, value) {
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sram16[address - exports2.RAM_START_ADDRESS >>> 1] = value;
          return;
        }
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.RAM_START_ADDRESS) {
          return;
        }
        const alignedAddress = (address & 4294967292) >>> 0;
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          const shift2 = (address & 3) << 3;
          if (peripheral.byteAddressable) {
            const offset2 = alignedAddress & 16383;
            const originalValue2 = peripheral.readUint32(offset2);
            peripheral.writeUint32(offset2, originalValue2 & ~(65535 << shift2) | (value & 65535) << shift2);
            return;
          }
          const atomicType = (alignedAddress & 12288) >> 12;
          const offset = alignedAddress & 4095;
          peripheral.writeUint32Atomic(offset, value & 65535 | (value & 65535) << 16, atomicType);
          return;
        }
        const shift = (address & 3) << 3;
        const originalValue = this.readUint32(alignedAddress);
        this.writeUint32(alignedAddress, originalValue & ~(65535 << shift) | (value & 65535) << shift);
      }
      dma_clearDREQ(dreq) {
        this.dma.clearDREQ(dreq);
      }
      dma_setDREQ(dreq) {
        this.dma.setDREQ(dreq);
      }
      get cycles() {
        return this.core[0].cycles;
      }
      gpioValues(start_index) {
        const { gpio } = this;
        let result = 0;
        const end_index = Math.min(start_index + 32, gpio.length);
        for (let gpioIndex = start_index; gpioIndex < end_index; gpioIndex++) {
          if (gpio[gpioIndex].inputValue) {
            result |= 1 << gpioIndex - start_index;
          }
        }
        return result;
      }
      gpioRawOutputValue(index) {
        const functionSelect = this.gpio[index].functionSelect;
        const mask = 1 << index;
        switch (functionSelect) {
          case gpio_pin_12.FUNCTION_PWM:
            return !!(this.pwm.gpioValue & mask);
          case gpio_pin_12.FUNCTION_SIO:
            return this.sio.getPinValue(index);
          case gpio_pin_12.FUNCTION_PIO0:
            return this.pio[0].getPinValue(index);
          case gpio_pin_12.FUNCTION_PIO1:
            return this.pio[1].getPinValue(index);
          case gpio_pin_12.FUNCTION_PIO2:
            return this.pio[2].getPinValue(index);
          default:
            return false;
        }
      }
      gpioRawOutputEnable(index) {
        const functionSelect = this.gpio[index].functionSelect;
        const mask = 1 << index;
        switch (functionSelect) {
          case gpio_pin_12.FUNCTION_PWM:
            return !!(this.pwm.gpioDirection & mask);
          case gpio_pin_12.FUNCTION_SIO:
            return this.sio.getOutputEnabled(index);
          case gpio_pin_12.FUNCTION_PIO0:
            return this.pio[0].getPinOutputEnabled(index);
          case gpio_pin_12.FUNCTION_PIO1:
            return this.pio[1].getPinOutputEnabled(index);
          case gpio_pin_12.FUNCTION_PIO2:
            return this.pio[2].getPinOutputEnabled(index);
          default:
            return false;
        }
      }
      gpioInputValueHasBeenSet(index) {
        if (this.gpio[index].functionSelect === gpio_pin_12.FUNCTION_PWM) {
          this.pwm.gpioOnInput(index);
        }
        for (const pio of this.pio) {
          for (const machine of pio.machines) {
            if (machine.enabled && machine.waiting && machine.waitType === pio_1.WaitType.Pin && machine.waitIndex === index) {
              machine.checkWait();
            }
          }
        }
      }
      setInterrupt(irq, value) {
        this.core0.setInterrupt(irq, value);
        this.core1.setInterrupt(irq, value);
      }
      setInterruptCore(irq, value, core) {
        this.core[core].setInterrupt(irq, value);
      }
      updateIOInterrupt() {
        let interruptValue = false;
        for (const pin of this.gpio) {
          if (pin.irqValue) {
            interruptValue = true;
          }
        }
        this.setInterrupt(irq_rp2350_1.IRQ.IO_IRQ_BANK0, interruptValue);
      }
      stepCores() {
        this.currentCore = 0;
        const elapsed = this.core[0].executeInstruction();
        this.currentCore = 1;
        while (this.core[1].cycles < this.core[0].cycles) {
          this.core[1].executeInstruction();
        }
        return elapsed;
      }
      stepThings(cycles) {
        for (let cycle = 0; cycle < cycles; cycle++) {
          this.pio[0].step();
          this.pio[1].step();
          this.pio[2].step();
        }
        const cycleNanos = 1e9 / this.clkSys;
        this.clock.tick(cycles * cycleNanos);
      }
      step() {
        this.stepThings(this.stepCores());
      }
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      stop() {
      }
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      execute() {
      }
    };
    exports2.RP2350 = RP2350;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/reset.js
var require_reset = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/reset.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPReset = void 0;
    var rp2350_12 = require_rp2350();
    var peripheral_12 = require_peripheral();
    var RESET = 0;
    var WDSEL = 4;
    var RESET_DONE = 8;
    var RPReset = class extends peripheral_12.BasePeripheral {
      constructor(rp2040, name) {
        super(rp2040, name);
        this.rp2040 = rp2040;
        this.name = name;
        this.reset = 0;
        this.wdsel = 0;
        this.reset_done = 33554431;
        this.reset_mask = 33554431;
        if (rp2040 instanceof rp2350_12.RP2350) {
          this.reset_done = this.reset_mask = 536870911;
        }
      }
      readUint32(offset) {
        switch (offset) {
          case RESET:
            return this.reset;
          case WDSEL:
            return this.wdsel;
          case RESET_DONE:
            return this.reset_done;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case RESET:
            this.reset = value & this.reset_mask;
            break;
          case WDSEL:
            this.wdsel = value & this.reset_mask;
            break;
          default:
            super.writeUint32(offset, value);
            break;
        }
      }
    };
    exports2.RPReset = RPReset;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/rtc.js
var require_rtc = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/rtc.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2040RTC = void 0;
    var peripheral_12 = require_peripheral();
    var RTC_SETUP0 = 4;
    var RTC_SETUP1 = 8;
    var RTC_CTRL = 12;
    var IRQ_SETUP_0 = 16;
    var RTC_RTC1 = 24;
    var RTC_RTC0 = 28;
    var RTC_ENABLE_BITS = 1;
    var RTC_ACTIVE_BITS = 2;
    var RTC_LOAD_BITS = 16;
    var SETUP_0_YEAR_SHIFT = 12;
    var SETUP_0_YEAR_MASK = 4095;
    var SETUP_0_MONTH_SHIFT = 8;
    var SETUP_0_MONTH_MASK = 15;
    var SETUP_0_DAY_SHIFT = 0;
    var SETUP_0_DAY_MASK = 31;
    var SETUP_1_HOUR_SHIFT = 16;
    var SETUP_1_HOUR_MASK = 31;
    var SETUP_1_MIN_SHIFT = 8;
    var SETUP_1_MIN_MASK = 63;
    var SETUP_1_SEC_SHIFT = 0;
    var SETUP_1_SEC_MASK = 63;
    var RTC_0_YEAR_SHIFT = 12;
    var RTC_0_YEAR_MASK = 4095;
    var RTC_0_MONTH_SHIFT = 8;
    var RTC_0_MONTH_MASK = 15;
    var RTC_0_DAY_SHIFT = 0;
    var RTC_0_DAY_MASK = 31;
    var RTC_1_DOTW_SHIFT = 24;
    var RTC_1_DOTW_MASK = 7;
    var RTC_1_HOUR_SHIFT = 16;
    var RTC_1_HOUR_MASK = 31;
    var RTC_1_MIN_SHIFT = 8;
    var RTC_1_MIN_MASK = 63;
    var RTC_1_SEC_SHIFT = 0;
    var RTC_1_SEC_MASK = 63;
    var RP2040RTC = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.setup0 = 0;
        this.setup1 = 0;
        this.rtc1 = 0;
        this.rtc0 = 0;
        this.ctrl = 0;
        this.baseline = new Date(2021, 0, 1);
        this.baselineNanos = 0;
      }
      readUint32(offset) {
        const date = new Date(this.baseline.getTime() + (this.rp2040.clock.nanos - this.baselineNanos) / 1e6);
        switch (offset) {
          case RTC_SETUP0:
            return this.setup0;
          case RTC_SETUP1:
            return this.setup1;
          case RTC_CTRL:
            return this.ctrl;
          case IRQ_SETUP_0:
            return 0;
          case RTC_RTC1:
            return (date.getFullYear() & RTC_0_YEAR_MASK) << RTC_0_YEAR_SHIFT | (date.getMonth() + 1 & RTC_0_MONTH_MASK) << RTC_0_MONTH_SHIFT | (date.getDate() & RTC_0_DAY_MASK) << RTC_0_DAY_SHIFT;
          case RTC_RTC0:
            return (date.getDay() & RTC_1_DOTW_MASK) << RTC_1_DOTW_SHIFT | (date.getHours() & RTC_1_HOUR_MASK) << RTC_1_HOUR_SHIFT | (date.getMinutes() & RTC_1_MIN_MASK) << RTC_1_MIN_SHIFT | (date.getSeconds() & RTC_1_SEC_MASK) << RTC_1_SEC_SHIFT;
          default:
            break;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case RTC_SETUP0:
            this.setup0 = value;
            break;
          case RTC_SETUP1:
            this.setup1 = value;
            break;
          case RTC_CTRL:
            if (value & RTC_LOAD_BITS) {
              this.ctrl |= RTC_LOAD_BITS;
            }
            if (value & RTC_ENABLE_BITS) {
              this.ctrl |= RTC_ENABLE_BITS;
              this.ctrl |= RTC_ACTIVE_BITS;
              if (this.ctrl & RTC_LOAD_BITS) {
                const year = this.setup0 >> SETUP_0_YEAR_SHIFT & SETUP_0_YEAR_MASK;
                const month = this.setup0 >> SETUP_0_MONTH_SHIFT & SETUP_0_MONTH_MASK;
                const day = this.setup0 >> SETUP_0_DAY_SHIFT & SETUP_0_DAY_MASK;
                const hour = this.setup1 >> SETUP_1_HOUR_SHIFT & SETUP_1_HOUR_MASK;
                const min = this.setup1 >> SETUP_1_MIN_SHIFT & SETUP_1_MIN_MASK;
                const sec = this.setup1 >> SETUP_1_SEC_SHIFT & SETUP_1_SEC_MASK;
                this.baseline = new Date(year, month - 1, day, hour, min, sec);
                this.baselineNanos = this.rp2040.clock.nanos;
                this.ctrl &= ~RTC_LOAD_BITS;
              }
            } else {
              this.ctrl &= ~RTC_ENABLE_BITS;
              this.ctrl &= ~RTC_ACTIVE_BITS;
            }
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RP2040RTC = RP2040RTC;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/ssi.js
var require_ssi = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/ssi.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPSSI = void 0;
    var peripheral_12 = require_peripheral();
    var SSI_TXFLR = 32;
    var SSI_RXFLR = 36;
    var SSI_SR = 40;
    var SSI_DR0 = 96;
    var SSI_SR_TFNF_BITS = 2;
    var SSI_SR_TFE_BITS = 4;
    var SSI_SR_RFNE_BITS = 8;
    var SSI_IDR = 88;
    var SSI_VERSION_ID = 92;
    var CMD_READ_STATUS = 5;
    var RPSSI = class extends peripheral_12.BasePeripheral {
      constructor() {
        super(...arguments);
        this.dr0 = 0;
      }
      readUint32(offset) {
        switch (offset) {
          case SSI_TXFLR:
            return 0;
          case SSI_RXFLR:
            return 0;
          case SSI_SR:
            return SSI_SR_TFE_BITS | SSI_SR_RFNE_BITS | SSI_SR_TFNF_BITS;
          case SSI_IDR:
            return 1364414537;
          case SSI_VERSION_ID:
            return 875573546;
          case SSI_DR0:
            return this.dr0;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case SSI_DR0:
            if (value === CMD_READ_STATUS) {
              this.dr0 = 0;
            }
            return;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RPSSI = RPSSI;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/syscfg.js
var require_syscfg = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/syscfg.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2040SysCfg = void 0;
    var peripheral_12 = require_peripheral();
    var PROC0_NMI_MASK = 0;
    var PROC1_NMI_MASK = 4;
    var RP2040SysCfg = class extends peripheral_12.BasePeripheral {
      readUint32(offset) {
        switch (offset) {
          case PROC0_NMI_MASK:
            return this.rp2040.core0.interruptNMIMask;
          case PROC1_NMI_MASK:
            return this.rp2040.core1.interruptNMIMask;
        }
        return super.readUint32(offset);
      }
      writeUint32(offset, value) {
        switch (offset) {
          case PROC0_NMI_MASK:
            this.rp2040.core0.interruptNMIMask = value;
            break;
          case PROC1_NMI_MASK:
            this.rp2040.core1.interruptNMIMask = value;
            break;
          default:
            super.writeUint32(offset, value);
        }
      }
    };
    exports2.RP2040SysCfg = RP2040SysCfg;
  }
});

// node_modules/rp2350js/dist/cjs/peripherals/sysinfo.js
var require_sysinfo = __commonJS({
  "node_modules/rp2350js/dist/cjs/peripherals/sysinfo.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2040SysInfo = void 0;
    var peripheral_12 = require_peripheral();
    var CHIP_ID = 0;
    var PLATFORM = 4;
    var GITREF_RP2040 = 64;
    var RP2040SysInfo = class extends peripheral_12.BasePeripheral {
      readUint32(offset) {
        switch (offset) {
          case CHIP_ID:
            return 268445991;
          case PLATFORM:
            return 2;
          case GITREF_RP2040:
            return 3771273960;
        }
        return super.readUint32(offset);
      }
    };
    exports2.RP2040SysInfo = RP2040SysInfo;
  }
});

// node_modules/rp2350js/dist/cjs/sio.js
var require_sio = __commonJS({
  "node_modules/rp2350js/dist/cjs/sio.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RPSIO = void 0;
    var sio_core_1 = require_sio_core();
    var fifo_1 = require_fifo();
    var CPUID = 0;
    var GPIO_IN = 4;
    var GPIO_HI_IN = 8;
    var GPIO_OUT = 16;
    var GPIO_OUT_SET = 20;
    var GPIO_OUT_CLR = 24;
    var GPIO_OUT_XOR = 28;
    var GPIO_OE = 32;
    var GPIO_OE_SET = 36;
    var GPIO_OE_CLR = 40;
    var GPIO_OE_XOR = 44;
    var GPIO_HI_OUT = 48;
    var GPIO_HI_OUT_SET = 52;
    var GPIO_HI_OUT_CLR = 56;
    var GPIO_HI_OUT_XOR = 60;
    var GPIO_HI_OE = 64;
    var GPIO_HI_OE_SET = 68;
    var GPIO_HI_OE_CLR = 72;
    var GPIO_HI_OE_XOR = 76;
    var GPIO_MASK = 1073741823;
    var SPINLOCK_ST = 92;
    var SPINLOCK0 = 256;
    var SPINLOCK31 = 380;
    var RPSIO = class {
      constructor(rp2040, sio_proc0_irq, sio_proc1_irq) {
        this.rp2040 = rp2040;
        this.sio_proc0_irq = sio_proc0_irq;
        this.sio_proc1_irq = sio_proc1_irq;
        this.gpioValue = 0;
        this.gpioOutputEnable = 0;
        this.qspiGpioValue = 0;
        this.qspiGpioOutputEnable = 0;
        this.spinLock = 0;
        const rxFIFO = new fifo_1.FIFO(8);
        const txFIFO = new fifo_1.FIFO(8);
        this.sioCore = [
          new sio_core_1.RPSIOCore(rp2040, rxFIFO, txFIFO, sio_proc0_irq, sio_proc1_irq, 0, 1),
          new sio_core_1.RPSIOCore(rp2040, txFIFO, rxFIFO, sio_proc1_irq, sio_proc0_irq, 1, 0)
        ];
      }
      readUint32(offset, cpuCore) {
        if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
          const bitIndexMask = 1 << (offset - SPINLOCK0) / 4;
          if (this.spinLock & bitIndexMask) {
            return 0;
          } else {
            this.spinLock |= bitIndexMask;
            return bitIndexMask;
          }
        }
        switch (offset) {
          case GPIO_IN:
            return this.rp2040.gpioValues(0);
          case GPIO_HI_IN: {
            const { qspi } = this.rp2040;
            let result = 0;
            for (let qspiIndex = 0; qspiIndex < qspi.length; qspiIndex++) {
              if (qspi[qspiIndex].inputValue) {
                result |= 1 << qspiIndex;
              }
            }
            return result;
          }
          case GPIO_OUT:
            return this.gpioValue;
          case GPIO_OE:
            return this.gpioOutputEnable;
          case GPIO_HI_OUT:
            return this.qspiGpioValue;
          case GPIO_HI_OE:
            return this.qspiGpioOutputEnable;
          case GPIO_OUT_SET:
          case GPIO_OUT_CLR:
          case GPIO_OUT_XOR:
          case GPIO_OE_SET:
          case GPIO_OE_CLR:
          case GPIO_OE_XOR:
          case GPIO_HI_OUT_SET:
          case GPIO_HI_OUT_CLR:
          case GPIO_HI_OUT_XOR:
          case GPIO_HI_OE_SET:
          case GPIO_HI_OE_CLR:
          case GPIO_HI_OE_XOR:
            return 0;
          // TODO verify with silicone
          case CPUID:
            return cpuCore;
          case SPINLOCK_ST:
            return this.spinLock;
        }
        return this.sioCore[cpuCore].readUint32(offset);
      }
      writeUint32(offset, value, cpuCore) {
        if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
          const bitIndexMask = ~(1 << (offset - SPINLOCK0) / 4);
          this.spinLock &= bitIndexMask;
          return;
        }
        const prevGpioValue = this.gpioValue;
        const prevGpioOutputEnable = this.gpioOutputEnable;
        switch (offset) {
          case GPIO_OUT:
            this.gpioValue = value & GPIO_MASK;
            break;
          case GPIO_OUT_SET:
            this.gpioValue |= value & GPIO_MASK;
            break;
          case GPIO_OUT_CLR:
            this.gpioValue &= ~value;
            break;
          case GPIO_OUT_XOR:
            this.gpioValue ^= value & GPIO_MASK;
            break;
          case GPIO_OE:
            this.gpioOutputEnable = value & GPIO_MASK;
            break;
          case GPIO_OE_SET:
            this.gpioOutputEnable |= value & GPIO_MASK;
            break;
          case GPIO_OE_CLR:
            this.gpioOutputEnable &= ~value;
            break;
          case GPIO_OE_XOR:
            this.gpioOutputEnable ^= value & GPIO_MASK;
            break;
          case GPIO_HI_OUT:
            this.qspiGpioValue = value & GPIO_MASK;
            break;
          case GPIO_HI_OUT_SET:
            this.qspiGpioValue |= value & GPIO_MASK;
            break;
          case GPIO_HI_OUT_CLR:
            this.qspiGpioValue &= ~value;
            break;
          case GPIO_HI_OUT_XOR:
            this.qspiGpioValue ^= value & GPIO_MASK;
            break;
          case GPIO_HI_OE:
            this.qspiGpioOutputEnable = value & GPIO_MASK;
            break;
          case GPIO_HI_OE_SET:
            this.qspiGpioOutputEnable |= value & GPIO_MASK;
            break;
          case GPIO_HI_OE_CLR:
            this.qspiGpioOutputEnable &= ~value;
            break;
          case GPIO_HI_OE_XOR:
            this.qspiGpioOutputEnable ^= value & GPIO_MASK;
            break;
          default:
            this.sioCore[cpuCore].writeUint32(offset, value);
        }
        const pinsToUpdate = this.gpioValue ^ prevGpioValue | this.gpioOutputEnable ^ prevGpioOutputEnable;
        if (pinsToUpdate) {
          const { gpio } = this.rp2040;
          for (let gpioIndex = 0; gpioIndex < gpio.length; gpioIndex++) {
            if (pinsToUpdate & 1 << gpioIndex) {
              gpio[gpioIndex].checkForUpdates();
            }
          }
        }
      }
    };
    exports2.RPSIO = RPSIO;
  }
});

// node_modules/rp2350js/dist/cjs/rp2040.js
var require_rp2040 = __commonJS({
  "node_modules/rp2350js/dist/cjs/rp2040.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.RP2040 = exports2.SIO_START_ADDRESS = exports2.DPRAM_START_ADDRESS = exports2.APB_START_ADDRESS = exports2.RAM_START_ADDRESS = exports2.FLASH_END_ADDRESS = exports2.FLASH_START_ADDRESS = void 0;
    var simulation_clock_1 = require_simulation_clock();
    var cortex_m0_core_1 = require_cortex_m0_core();
    var gpio_pin_12 = require_gpio_pin();
    var irq_1 = require_irq();
    var adc_1 = require_adc();
    var busctrl_1 = require_busctrl();
    var clocks_1 = require_clocks();
    var dma_1 = require_dma();
    var i2c_12 = require_i2c();
    var io_1 = require_io();
    var pads_1 = require_pads();
    var peripheral_12 = require_peripheral();
    var pio_1 = require_pio();
    var ppb_1 = require_ppb();
    var pwm_1 = require_pwm();
    var reset_1 = require_reset();
    var rtc_1 = require_rtc();
    var spi_1 = require_spi();
    var ssi_1 = require_ssi();
    var syscfg_1 = require_syscfg();
    var sysinfo_1 = require_sysinfo();
    var tbman_1 = require_tbman();
    var timer_1 = require_timer();
    var uart_1 = require_uart();
    var usb_12 = require_usb();
    var sio_1 = require_sio();
    var watchdog_1 = require_watchdog();
    var logging_12 = require_logging();
    var bootroms_1 = require_bootroms();
    var load_firmware_1 = require_load_firmware();
    exports2.FLASH_START_ADDRESS = 268435456;
    exports2.FLASH_END_ADDRESS = 335544320;
    exports2.RAM_START_ADDRESS = 536870912;
    exports2.APB_START_ADDRESS = 1073741824;
    exports2.DPRAM_START_ADDRESS = 1343225856;
    exports2.SIO_START_ADDRESS = 3489660928;
    var LOG_NAME = "RP2040";
    var KB = 1024;
    var MB = 1024 * KB;
    var MHz = 1e6;
    var RP2040 = class {
      get core0() {
        return this.core[0];
      }
      get core1() {
        return this.core[1];
      }
      constructor(options = {}) {
        this.bootrom = new Uint32Array(4 * KB);
        this.sram = new Uint8Array(264 * KB);
        this.sramView = new DataView(this.sram.buffer);
        this.flash = new Uint8Array(16 * MB);
        this.flash16 = new Uint16Array(this.flash.buffer);
        this.flashView = new DataView(this.flash.buffer);
        this.usbDPRAM = new Uint8Array(4 * KB);
        this.usbDPRAMView = new DataView(this.usbDPRAM.buffer);
        this.identifier = "rp2040";
        this.core = [
          new cortex_m0_core_1.CortexM0Core(this, "CortexM0Core0", 0),
          new cortex_m0_core_1.CortexM0Core(this, "CortexM0Core1", 1)
        ];
        this.clock = new simulation_clock_1.SimulationClock();
        this.clkSys = 125 * MHz;
        this.clkPeri = 125 * MHz;
        this.ppb = new ppb_1.RPPPB(this, "PPB");
        this.sio = new sio_1.RPSIO(this, irq_1.IRQ.SIO_PROC0, irq_1.IRQ.SIO_PROC1);
        this.uart = [
          new uart_1.RPUART(this, "UART0", irq_1.IRQ.UART0, {
            rx: dma_1.DREQChannel.DREQ_UART0_RX,
            tx: dma_1.DREQChannel.DREQ_UART0_TX
          }),
          new uart_1.RPUART(this, "UART1", irq_1.IRQ.UART1, {
            rx: dma_1.DREQChannel.DREQ_UART1_RX,
            tx: dma_1.DREQChannel.DREQ_UART1_TX
          })
        ];
        this.i2c = [new i2c_12.RPI2C(this, "I2C0", irq_1.IRQ.I2C0), new i2c_12.RPI2C(this, "I2C1", irq_1.IRQ.I2C1)];
        this.pwm = new pwm_1.RPPWM(this, "PWM_BASE", irq_1.IRQ.PWM_WRAP, dma_1.DREQChannel.DREQ_PWM_WRAP0);
        this.adc = new adc_1.RPADC(this, "ADC", irq_1.IRQ.ADC_FIFO, dma_1.DREQChannel.DREQ_ADC);
        this.gpio = Array(30).fill(0).map((v, i) => new gpio_pin_12.GPIOPin(this, i));
        this.qspi = [
          new gpio_pin_12.GPIOPin(this, 0, "SCLK"),
          new gpio_pin_12.GPIOPin(this, 1, "SS"),
          new gpio_pin_12.GPIOPin(this, 2, "SD0"),
          new gpio_pin_12.GPIOPin(this, 3, "SD1"),
          new gpio_pin_12.GPIOPin(this, 4, "SD2"),
          new gpio_pin_12.GPIOPin(this, 5, "SD3")
        ];
        this.dma = new dma_1.RPDMA(this, "DMA", irq_1.IRQ.DMA_IRQ0);
        this.pio = [
          new pio_1.RPPIO(this, "PIO0", irq_1.IRQ.PIO0_IRQ0, 0, dma_1.DREQChannel.DREQ_PIO0_RX0, dma_1.DREQChannel.DREQ_PIO0_TX0),
          new pio_1.RPPIO(this, "PIO1", irq_1.IRQ.PIO1_IRQ0, 1, dma_1.DREQChannel.DREQ_PIO1_RX0, dma_1.DREQChannel.DREQ_PIO1_TX0)
        ];
        this.usbCtrl = new usb_12.RPUSBController(this, "USB", irq_1.IRQ.USBCTRL);
        this.spi = [
          new spi_1.RPSPI(this, "SPI0", irq_1.IRQ.SPI0, {
            rx: dma_1.DREQChannel.DREQ_SPI0_RX,
            tx: dma_1.DREQChannel.DREQ_SPI0_TX
          }),
          new spi_1.RPSPI(this, "SPI1", irq_1.IRQ.SPI1, {
            rx: dma_1.DREQChannel.DREQ_SPI1_RX,
            tx: dma_1.DREQChannel.DREQ_SPI1_TX
          })
        ];
        this.logger = new logging_12.ConsoleLogger(logging_12.LogLevel.Debug, true);
        this.peripherals = {
          98304: new ssi_1.RPSSI(this, "SSI"),
          262144: new sysinfo_1.RP2040SysInfo(this, "SYSINFO_BASE"),
          262148: new syscfg_1.RP2040SysCfg(this, "SYSCFG"),
          262152: new clocks_1.RPClocks(this, "CLOCKS_BASE"),
          262156: new reset_1.RPReset(this, "RESETS_BASE"),
          262160: new peripheral_12.UnimplementedPeripheral(this, "PSM_BASE"),
          262164: new io_1.RPIO(this, "IO_BANK0_BASE"),
          262168: new peripheral_12.UnimplementedPeripheral(this, "IO_QSPI_BASE"),
          262172: new pads_1.RPPADS(this, "PADS_BANK0_BASE", "bank0"),
          262176: new pads_1.RPPADS(this, "PADS_QSPI_BASE", "qspi"),
          262180: new peripheral_12.UnimplementedPeripheral(this, "XOSC_BASE"),
          262184: new peripheral_12.UnimplementedPeripheral(this, "PLL_SYS_BASE"),
          262188: new peripheral_12.UnimplementedPeripheral(this, "PLL_USB_BASE"),
          262192: new busctrl_1.RPBUSCTRL(this, "BUSCTRL_BASE"),
          262196: this.uart[0],
          262200: this.uart[1],
          262204: this.spi[0],
          262208: this.spi[1],
          262212: this.i2c[0],
          262216: this.i2c[1],
          262220: this.adc,
          262224: this.pwm,
          262228: new timer_1.RPTimer(this, "TIMER_BASE", irq_1.IRQ.TIMER_0),
          262232: new watchdog_1.RPWatchdog(this, "WATCHDOG_BASE"),
          262236: new rtc_1.RP2040RTC(this, "RTC_BASE"),
          262240: new peripheral_12.UnimplementedPeripheral(this, "ROSC_BASE"),
          262244: new peripheral_12.UnimplementedPeripheral(this, "VREG_AND_CHIP_RESET_BASE"),
          262252: new tbman_1.RPTBMAN(this, "TBMAN_BASE"),
          327680: this.dma,
          327952: this.usbCtrl,
          328192: this.pio[0],
          328448: this.pio[1]
        };
        this.onBreak = (code) => {
        };
        this.onTrace = (coreNumber, pc, tag) => {
        };
        this.currentCore = 0;
        this.disassembly = "";
        this.bootrom.set(bootroms_1.bootromB1);
        this.flash.fill(255);
        this.reset();
        this.core[0].otherCore = this.core[1];
        this.core[1].otherCore = this.core[0];
        if (options.loadFirmware) {
          this.loadFirmware(options.loadFirmware);
        }
      }
      loadBootrom(bootromData) {
        this.bootrom.set(bootromData);
        this.reset();
      }
      loadDisassembly(dis) {
        this.disassembly = dis;
      }
      /**
       * Load firmware from a HEX or UF2 file, then (by default) re-initialise
       * the chip so the cores start ready to boot the loaded image. See
       * `src/utils/load-firmware.ts` for option details.
       */
      loadFirmware(path, options) {
        return (0, load_firmware_1.loadFirmware)(this, path, options);
      }
      reset() {
        for (const c of this.core)
          c.reset();
        this.pwm.reset();
      }
      readUint32(address) {
        address = address >>> 0;
        if (address & 3) {
          this.logger.error(LOG_NAME, `read from address ${address.toString(16)}, which is not 32 bit aligned`);
        }
        const { bootrom } = this;
        if (address < bootrom.length * 4) {
          return bootrom[address / 4];
        } else if (address >= exports2.FLASH_START_ADDRESS && address < exports2.FLASH_END_ADDRESS) {
          const offset = address & 16777215;
          return this.flashView.getUint32(offset, true);
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sramView.getUint32(address - exports2.RAM_START_ADDRESS, true);
        } else if (address >= exports2.DPRAM_START_ADDRESS && address < exports2.DPRAM_START_ADDRESS + this.usbDPRAM.length) {
          return this.usbDPRAMView.getUint32(address - exports2.DPRAM_START_ADDRESS, true);
        } else if (address >>> 12 === 917518) {
          return this.ppb.readUint32ViaCore(address & 4095, this.currentCore);
        } else if (address >= exports2.SIO_START_ADDRESS && address < exports2.SIO_START_ADDRESS + 268435456) {
          return this.sio.readUint32(address - exports2.SIO_START_ADDRESS, this.currentCore);
        }
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          return peripheral.readUint32(address & 16383);
        }
        this.logger.warn(LOG_NAME, `Read from invalid memory address: ${address.toString(16)}`);
        return 4294967295;
      }
      findPeripheral(address) {
        return this.peripherals[address >>> 14 << 2];
      }
      /** We assume the address is 16-bit aligned */
      readUint16(address) {
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.FLASH_START_ADDRESS + this.flash.length) {
          return this.flashView.getUint16(address - exports2.FLASH_START_ADDRESS, true);
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sramView.getUint16(address - exports2.RAM_START_ADDRESS, true);
        }
        const value = this.readUint32(address & 4294967292);
        return address & 2 ? (value & 4294901760) >>> 16 : value & 65535;
      }
      readUint8(address) {
        if (address >= exports2.FLASH_START_ADDRESS && address < exports2.FLASH_START_ADDRESS + this.flash.length) {
          return this.flash[address - exports2.FLASH_START_ADDRESS];
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          return this.sram[address - exports2.RAM_START_ADDRESS];
        }
        const value = this.readUint16(address & 4294967294);
        return (address & 1 ? (value & 65280) >>> 8 : value & 255) >>> 0;
      }
      writeUint32(address, value) {
        address = address >>> 0;
        const { bootrom } = this;
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          const atomicType = (address & 12288) >> 12;
          const offset = address & 4095;
          peripheral.writeUint32Atomic(offset, value, atomicType);
        } else if (address < bootrom.length * 4) {
          bootrom[address / 4] = value;
        } else if (address >= exports2.FLASH_START_ADDRESS && address < exports2.FLASH_START_ADDRESS + this.flash.length) {
          this.flashView.setUint32(address - exports2.FLASH_START_ADDRESS, value, true);
        } else if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sramView.setUint32(address - exports2.RAM_START_ADDRESS, value, true);
        } else if (address >= exports2.DPRAM_START_ADDRESS && address < exports2.DPRAM_START_ADDRESS + this.usbDPRAM.length) {
          const offset = address - exports2.DPRAM_START_ADDRESS;
          this.usbDPRAMView.setUint32(offset, value, true);
          this.usbCtrl.DPRAMUpdated(offset, value);
        } else if (address >= exports2.SIO_START_ADDRESS && address < exports2.SIO_START_ADDRESS + 268435456) {
          this.sio.writeUint32(address - exports2.SIO_START_ADDRESS, value, this.currentCore);
        } else if (address >>> 12 === 917518) {
          this.ppb.writeUint32ViaCore(address & 4095, value, this.currentCore);
        } else {
          this.logger.warn(LOG_NAME, `Write to undefined address: ${address.toString(16)}`);
        }
      }
      writeUint8(address, value) {
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sram[address - exports2.RAM_START_ADDRESS] = value;
          return;
        }
        const alignedAddress = (address & 4294967292) >>> 0;
        const offset = address & 3;
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          const atomicType = (alignedAddress & 12288) >> 12;
          const offset2 = alignedAddress & 4095;
          peripheral.writeUint32Atomic(offset2, value & 255 | (value & 255) << 8 | (value & 255) << 16 | (value & 255) << 24, atomicType);
          return;
        }
        if (address >= exports2.SIO_START_ADDRESS) {
          this.writeUint32(alignedAddress, value & 255 | (value & 255) << 8 | (value & 255) << 16 | (value & 255) << 24);
          return;
        }
        const originalValue = this.readUint32(alignedAddress);
        const newValue = new Uint32Array([originalValue]);
        new DataView(newValue.buffer).setUint8(offset, value);
        this.writeUint32(alignedAddress, newValue[0]);
      }
      writeUint16(address, value) {
        if (address >= exports2.RAM_START_ADDRESS && address < exports2.RAM_START_ADDRESS + this.sram.length) {
          this.sramView.setUint16(address - exports2.RAM_START_ADDRESS, value, true);
          return;
        }
        const alignedAddress = (address & 4294967292) >>> 0;
        const offset = address & 3;
        const peripheral = this.findPeripheral(address);
        if (peripheral) {
          const atomicType = (alignedAddress & 12288) >> 12;
          const offset2 = alignedAddress & 4095;
          peripheral.writeUint32Atomic(offset2, value & 65535 | (value & 65535) << 16, atomicType);
          return;
        }
        if (address >= exports2.SIO_START_ADDRESS) {
          this.writeUint32(alignedAddress, value & 65535 | (value & 65535) << 16);
          return;
        }
        const originalValue = this.readUint32(alignedAddress);
        const newValue = new Uint32Array([originalValue]);
        new DataView(newValue.buffer).setUint16(offset, value, true);
        this.writeUint32(alignedAddress, newValue[0]);
      }
      dma_clearDREQ(dreq) {
        this.dma.clearDREQ(dreq);
      }
      dma_setDREQ(dreq) {
        this.dma.setDREQ(dreq);
      }
      get cycles() {
        return this.core[0].cycles;
      }
      gpioValues(start_index) {
        const { gpio } = this;
        let result = 0;
        for (let gpioIndex = start_index; gpioIndex < gpio.length; gpioIndex++) {
          if (gpio[gpioIndex].inputValue) {
            result |= 1 << gpioIndex;
          }
        }
        return result;
      }
      gpioRawOutputValue(index) {
        const functionSelect = this.gpio[index].functionSelect;
        const mask = 1 << index;
        switch (functionSelect) {
          case gpio_pin_12.FUNCTION_PWM:
            return !!(this.pwm.gpioValue & mask);
          case gpio_pin_12.FUNCTION_SIO:
            return !!(this.sio.gpioValue & mask);
          case gpio_pin_12.FUNCTION_PIO0:
            return this.pio[0].getPinValue(index);
          case gpio_pin_12.FUNCTION_PIO1:
            return this.pio[1].getPinValue(index);
          default:
            return false;
        }
      }
      gpioRawOutputEnable(index) {
        const functionSelect = this.gpio[index].functionSelect;
        const mask = 1 << index;
        switch (functionSelect) {
          case gpio_pin_12.FUNCTION_PWM:
            return !!(this.pwm.gpioDirection & mask);
          case gpio_pin_12.FUNCTION_SIO:
            return !!(this.sio.gpioOutputEnable & mask);
          case gpio_pin_12.FUNCTION_PIO0:
            return this.pio[0].getPinOutputEnabled(index);
          case gpio_pin_12.FUNCTION_PIO1:
            return this.pio[1].getPinOutputEnabled(index);
          default:
            return false;
        }
      }
      gpioInputValueHasBeenSet(index) {
        if (this.gpio[index].functionSelect === gpio_pin_12.FUNCTION_PWM) {
          this.pwm.gpioOnInput(index);
        }
        for (const pio of this.pio) {
          for (const machine of pio.machines) {
            if (machine.enabled && machine.waiting && machine.waitType === pio_1.WaitType.Pin && machine.waitIndex === index) {
              machine.checkWait();
            }
          }
        }
      }
      setInterrupt(irq, value) {
        this.core0.setInterrupt(irq, value);
        this.core1.setInterrupt(irq, value);
      }
      setInterruptCore(irq, value, core) {
        this.core[core].setInterrupt(irq, value);
      }
      updateIOInterrupt() {
        let interruptValue = false;
        for (const pin of this.gpio) {
          if (pin.irqValue) {
            interruptValue = true;
          }
        }
        this.setInterrupt(irq_1.IRQ.IO_BANK0, interruptValue);
      }
      stepCores() {
        const core0StartCycles = this.core[0].cycles;
        this.currentCore = 0;
        this.core[0].executeInstruction();
        this.currentCore = 1;
        while (this.core[1].cycles < this.core[0].cycles) {
          this.core[1].executeInstruction();
        }
        return this.core[0].cycles - core0StartCycles;
      }
      stepThings(cycles) {
        for (let cycle = 0; cycle < cycles; cycle++) {
          this.pio[0].step();
          this.pio[1].step();
        }
        const cycleNanos = 1e9 / this.clkSys;
        this.clock.tick(cycles * cycleNanos);
      }
      step() {
        this.stepThings(this.stepCores());
      }
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      stop() {
      }
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      execute() {
      }
    };
    exports2.RP2040 = RP2040;
  }
});

// node_modules/rp2350js/dist/cjs/usb/interfaces.js
var require_interfaces = __commonJS({
  "node_modules/rp2350js/dist/cjs/usb/interfaces.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.DescriptorType = exports2.SetupRequest = exports2.SetupRecipient = exports2.SetupType = exports2.DataDirection = void 0;
    var DataDirection;
    (function(DataDirection2) {
      DataDirection2[DataDirection2["HostToDevice"] = 0] = "HostToDevice";
      DataDirection2[DataDirection2["DeviceToHost"] = 1] = "DeviceToHost";
    })(DataDirection || (exports2.DataDirection = DataDirection = {}));
    var SetupType;
    (function(SetupType2) {
      SetupType2[SetupType2["Standard"] = 0] = "Standard";
      SetupType2[SetupType2["Class"] = 1] = "Class";
      SetupType2[SetupType2["Vendor"] = 2] = "Vendor";
      SetupType2[SetupType2["Reserved"] = 3] = "Reserved";
    })(SetupType || (exports2.SetupType = SetupType = {}));
    var SetupRecipient;
    (function(SetupRecipient2) {
      SetupRecipient2[SetupRecipient2["Device"] = 0] = "Device";
      SetupRecipient2[SetupRecipient2["Interface"] = 1] = "Interface";
      SetupRecipient2[SetupRecipient2["Endpoint"] = 2] = "Endpoint";
      SetupRecipient2[SetupRecipient2["Other"] = 3] = "Other";
    })(SetupRecipient || (exports2.SetupRecipient = SetupRecipient = {}));
    var SetupRequest;
    (function(SetupRequest2) {
      SetupRequest2[SetupRequest2["GetStatus"] = 0] = "GetStatus";
      SetupRequest2[SetupRequest2["ClearFeature"] = 1] = "ClearFeature";
      SetupRequest2[SetupRequest2["Reserved1"] = 2] = "Reserved1";
      SetupRequest2[SetupRequest2["SetFeature"] = 3] = "SetFeature";
      SetupRequest2[SetupRequest2["Reserved2"] = 4] = "Reserved2";
      SetupRequest2[SetupRequest2["SetAddress"] = 5] = "SetAddress";
      SetupRequest2[SetupRequest2["GetDescriptor"] = 6] = "GetDescriptor";
      SetupRequest2[SetupRequest2["SetDescriptor"] = 7] = "SetDescriptor";
      SetupRequest2[SetupRequest2["GetConfiguration"] = 8] = "GetConfiguration";
      SetupRequest2[SetupRequest2["SetDeviceConfiguration"] = 9] = "SetDeviceConfiguration";
      SetupRequest2[SetupRequest2["GetInterface"] = 10] = "GetInterface";
      SetupRequest2[SetupRequest2["SetInterface"] = 11] = "SetInterface";
      SetupRequest2[SetupRequest2["SynchFrame"] = 12] = "SynchFrame";
    })(SetupRequest || (exports2.SetupRequest = SetupRequest = {}));
    var DescriptorType;
    (function(DescriptorType2) {
      DescriptorType2[DescriptorType2["Device"] = 1] = "Device";
      DescriptorType2[DescriptorType2["Configration"] = 2] = "Configration";
      DescriptorType2[DescriptorType2["String"] = 3] = "String";
      DescriptorType2[DescriptorType2["Interface"] = 4] = "Interface";
      DescriptorType2[DescriptorType2["Endpoint"] = 5] = "Endpoint";
    })(DescriptorType || (exports2.DescriptorType = DescriptorType = {}));
  }
});

// node_modules/rp2350js/dist/cjs/usb/setup.js
var require_setup = __commonJS({
  "node_modules/rp2350js/dist/cjs/usb/setup.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.createSetupPacket = createSetupPacket;
    exports2.setDeviceAddressPacket = setDeviceAddressPacket;
    exports2.getDescriptorPacket = getDescriptorPacket;
    exports2.setDeviceConfigurationPacket = setDeviceConfigurationPacket;
    var interfaces_12 = require_interfaces();
    function createSetupPacket(params) {
      const setupPacket = new Uint8Array(8);
      setupPacket[0] = params.dataDirection << 7 | params.type << 5 | params.recipient;
      setupPacket[1] = params.bRequest;
      setupPacket[2] = params.wValue & 255;
      setupPacket[3] = params.wValue >> 8 & 255;
      setupPacket[4] = params.wIndex & 255;
      setupPacket[5] = params.wIndex >> 8 & 255;
      setupPacket[6] = params.wLength & 255;
      setupPacket[7] = params.wLength >> 8 & 255;
      return setupPacket;
    }
    function setDeviceAddressPacket(address) {
      return createSetupPacket({
        dataDirection: interfaces_12.DataDirection.HostToDevice,
        type: interfaces_12.SetupType.Standard,
        recipient: interfaces_12.SetupRecipient.Device,
        bRequest: interfaces_12.SetupRequest.SetAddress,
        wValue: address,
        wIndex: 0,
        wLength: 0
      });
    }
    function getDescriptorPacket(type, length, index = 0) {
      return createSetupPacket({
        dataDirection: interfaces_12.DataDirection.DeviceToHost,
        type: interfaces_12.SetupType.Standard,
        recipient: interfaces_12.SetupRecipient.Device,
        bRequest: interfaces_12.SetupRequest.GetDescriptor,
        wValue: type << 8,
        wIndex: index,
        wLength: length
      });
    }
    function setDeviceConfigurationPacket(configurationNumber) {
      return createSetupPacket({
        dataDirection: interfaces_12.DataDirection.HostToDevice,
        type: interfaces_12.SetupType.Standard,
        recipient: interfaces_12.SetupRecipient.Device,
        bRequest: interfaces_12.SetupRequest.SetDeviceConfiguration,
        wValue: configurationNumber,
        wIndex: 0,
        wLength: 0
      });
    }
  }
});

// node_modules/rp2350js/dist/cjs/usb/cdc.js
var require_cdc = __commonJS({
  "node_modules/rp2350js/dist/cjs/usb/cdc.js"(exports2) {
    "use strict";
    Object.defineProperty(exports2, "__esModule", { value: true });
    exports2.USBCDC = void 0;
    exports2.extractEndpointNumbers = extractEndpointNumbers;
    var fifo_1 = require_fifo();
    var interfaces_12 = require_interfaces();
    var setup_12 = require_setup();
    var CDC_REQUEST_SET_CONTROL_LINE_STATE = 34;
    var CDC_DTR = 1 << 0;
    var CDC_RTS = 1 << 1;
    var CDC_DATA_CLASS = 10;
    var ENDPOINT_BULK = 2;
    var TX_FIFO_SIZE = 512;
    var ENDPOINT_ZERO = 0;
    var CONFIGURATION_DESCRIPTOR_SIZE = 9;
    function extractEndpointNumbers(descriptors) {
      let index = 0;
      let foundInterface = false;
      const result = {
        in: -1,
        out: -1
      };
      while (index < descriptors.length) {
        const len = descriptors[index];
        if (len < 2 || descriptors.length < index + len) {
          break;
        }
        const type = descriptors[index + 1];
        if (type === interfaces_12.DescriptorType.Interface && len === 9) {
          const numEndpoints = descriptors[index + 4];
          const interfaceClass = descriptors[index + 5];
          foundInterface = numEndpoints === 2 && interfaceClass === CDC_DATA_CLASS;
        }
        if (foundInterface && type === interfaces_12.DescriptorType.Endpoint && len === 7) {
          const address = descriptors[index + 2];
          const attributes = descriptors[index + 3];
          if ((attributes & 3) === ENDPOINT_BULK) {
            if (address & 128) {
              result.in = address & 15;
            } else {
              result.out = address & 15;
            }
          }
        }
        index += descriptors[index];
      }
      return result;
    }
    var USBCDC = class {
      constructor(usb) {
        this.usb = usb;
        this.txFIFO = new fifo_1.FIFO(TX_FIFO_SIZE);
        this.initialized = false;
        this.descriptorsSize = null;
        this.descriptors = [];
        this.outEndpoint = -1;
        this.inEndpoint = -1;
        this.pendingOutReadSize = 0;
        this.usb.onUSBEnabled = () => {
          this.usb.resetDevice();
        };
        this.usb.onResetReceived = () => {
          this.usb.sendSetupPacket((0, setup_12.setDeviceAddressPacket)(1));
        };
        this.usb.onEndpointWrite = (endpoint, buffer) => {
          var _a, _b;
          if (endpoint === ENDPOINT_ZERO && buffer.length === 0) {
            if (this.descriptorsSize == null) {
              this.usb.sendSetupPacket((0, setup_12.getDescriptorPacket)(interfaces_12.DescriptorType.Configration, CONFIGURATION_DESCRIPTOR_SIZE));
            } else if (!this.initialized) {
              this.cdcSetControlLineState();
              (_a = this.onDeviceConnected) === null || _a === void 0 ? void 0 : _a.call(this);
            }
          }
          if (endpoint === ENDPOINT_ZERO && buffer.length > 1) {
            if (buffer.length === CONFIGURATION_DESCRIPTOR_SIZE && buffer[1] === interfaces_12.DescriptorType.Configration && this.descriptorsSize == null) {
              this.descriptorsSize = buffer[3] << 8 | buffer[2];
              this.usb.sendSetupPacket((0, setup_12.getDescriptorPacket)(interfaces_12.DescriptorType.Configration, this.descriptorsSize));
            } else if (this.descriptorsSize != null && this.descriptors.length < this.descriptorsSize) {
              this.descriptors.push(...buffer);
            }
            if (this.descriptorsSize === this.descriptors.length) {
              const endpoints = extractEndpointNumbers(this.descriptors);
              this.inEndpoint = endpoints.in;
              this.outEndpoint = endpoints.out;
              this.usb.sendSetupPacket((0, setup_12.setDeviceConfigurationPacket)(1));
            }
          }
          if (endpoint === this.inEndpoint) {
            (_b = this.onSerialData) === null || _b === void 0 ? void 0 : _b.call(this, buffer);
          }
        };
        this.usb.onEndpointRead = (endpoint, size) => {
          if (endpoint === this.outEndpoint) {
            if (this.txFIFO.itemCount > 0) {
              this.deliverOutData(size);
            } else {
              this.pendingOutReadSize = size;
            }
          }
        };
      }
      cdcSetControlLineState(value = CDC_DTR | CDC_RTS, interfaceNumber = 0) {
        this.usb.sendSetupPacket((0, setup_12.createSetupPacket)({
          dataDirection: interfaces_12.DataDirection.HostToDevice,
          type: interfaces_12.SetupType.Class,
          recipient: interfaces_12.SetupRecipient.Device,
          bRequest: CDC_REQUEST_SET_CONTROL_LINE_STATE,
          wValue: value,
          wIndex: interfaceNumber,
          wLength: 0
        }));
        this.initialized = true;
      }
      deliverOutData(size) {
        const buffer = new Uint8Array(Math.min(size, this.txFIFO.itemCount));
        for (let i = 0; i < buffer.length; i++) {
          buffer[i] = this.txFIFO.pull();
        }
        this.usb.endpointReadDone(this.outEndpoint, buffer);
      }
      sendSerialByte(data) {
        this.txFIFO.push(data);
        if (this.pendingOutReadSize > 0) {
          const size = this.pendingOutReadSize;
          this.pendingOutReadSize = 0;
          this.deliverOutData(size);
        }
      }
    };
    exports2.USBCDC = USBCDC;
  }
});

// node_modules/rp2350js/dist/cjs/index.js
Object.defineProperty(exports, "__esModule", { value: true });
exports.RPPPB2350 = exports.conditionPassed = exports.M33Registers = exports.Fault = exports.CortexM33Core = exports.ConsoleLogger = exports.setDeviceConfigurationPacket = exports.setDeviceAddressPacket = exports.getDescriptorPacket = exports.createSetupPacket = exports.SetupType = exports.SetupRequest = exports.SetupRecipient = exports.DescriptorType = exports.DataDirection = exports.USBCDC = exports.RP2350 = exports.RP2040 = exports.RPUSBController = exports.I2CMode = exports.I2CSpeed = exports.RPI2C = exports.BasePeripheral = exports.GPIOPinState = exports.GPIOPin = void 0;
var gpio_pin_1 = require_gpio_pin();
Object.defineProperty(exports, "GPIOPin", { enumerable: true, get: function() {
  return gpio_pin_1.GPIOPin;
} });
Object.defineProperty(exports, "GPIOPinState", { enumerable: true, get: function() {
  return gpio_pin_1.GPIOPinState;
} });
var peripheral_1 = require_peripheral();
Object.defineProperty(exports, "BasePeripheral", { enumerable: true, get: function() {
  return peripheral_1.BasePeripheral;
} });
var i2c_1 = require_i2c();
Object.defineProperty(exports, "RPI2C", { enumerable: true, get: function() {
  return i2c_1.RPI2C;
} });
Object.defineProperty(exports, "I2CSpeed", { enumerable: true, get: function() {
  return i2c_1.I2CSpeed;
} });
Object.defineProperty(exports, "I2CMode", { enumerable: true, get: function() {
  return i2c_1.I2CMode;
} });
var usb_1 = require_usb();
Object.defineProperty(exports, "RPUSBController", { enumerable: true, get: function() {
  return usb_1.RPUSBController;
} });
var rp2040_1 = require_rp2040();
Object.defineProperty(exports, "RP2040", { enumerable: true, get: function() {
  return rp2040_1.RP2040;
} });
var rp2350_1 = require_rp2350();
Object.defineProperty(exports, "RP2350", { enumerable: true, get: function() {
  return rp2350_1.RP2350;
} });
var cdc_1 = require_cdc();
Object.defineProperty(exports, "USBCDC", { enumerable: true, get: function() {
  return cdc_1.USBCDC;
} });
var interfaces_1 = require_interfaces();
Object.defineProperty(exports, "DataDirection", { enumerable: true, get: function() {
  return interfaces_1.DataDirection;
} });
Object.defineProperty(exports, "DescriptorType", { enumerable: true, get: function() {
  return interfaces_1.DescriptorType;
} });
Object.defineProperty(exports, "SetupRecipient", { enumerable: true, get: function() {
  return interfaces_1.SetupRecipient;
} });
Object.defineProperty(exports, "SetupRequest", { enumerable: true, get: function() {
  return interfaces_1.SetupRequest;
} });
Object.defineProperty(exports, "SetupType", { enumerable: true, get: function() {
  return interfaces_1.SetupType;
} });
var setup_1 = require_setup();
Object.defineProperty(exports, "createSetupPacket", { enumerable: true, get: function() {
  return setup_1.createSetupPacket;
} });
Object.defineProperty(exports, "getDescriptorPacket", { enumerable: true, get: function() {
  return setup_1.getDescriptorPacket;
} });
Object.defineProperty(exports, "setDeviceAddressPacket", { enumerable: true, get: function() {
  return setup_1.setDeviceAddressPacket;
} });
Object.defineProperty(exports, "setDeviceConfigurationPacket", { enumerable: true, get: function() {
  return setup_1.setDeviceConfigurationPacket;
} });
var logging_1 = require_logging();
Object.defineProperty(exports, "ConsoleLogger", { enumerable: true, get: function() {
  return logging_1.ConsoleLogger;
} });
var core_1 = require_core();
Object.defineProperty(exports, "CortexM33Core", { enumerable: true, get: function() {
  return core_1.CortexM33Core;
} });
Object.defineProperty(exports, "Fault", { enumerable: true, get: function() {
  return core_1.Fault;
} });
var registers_1 = require_registers();
Object.defineProperty(exports, "M33Registers", { enumerable: true, get: function() {
  return registers_1.M33Registers;
} });
var conditions_1 = require_conditions();
Object.defineProperty(exports, "conditionPassed", { enumerable: true, get: function() {
  return conditions_1.conditionPassed;
} });
var ppb_rp2350_1 = require_ppb_rp2350();
Object.defineProperty(exports, "RPPPB2350", { enumerable: true, get: function() {
  return ppb_rp2350_1.RPPPB2350;
} });
