"""Tk GUI for the developer-only MicroPython Studio hardware sandbox."""
import json
from pathlib import Path
import queue
import threading
import tkinter as tk
from tkinter import ttk, filedialog, messagebox, simpledialog
import webbrowser

from sandbox_core import PROFILES, GROUPS, REPORT, command_catalogue, inventory, run_sandbox, flash_esp, inspect_pico_uf2
from sandbox_auto import Enrollment, PlugTrigger, full_plan
from sandbox_matrix import write_dashboard


class Sandbox(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("MicroPython Studio | Hardware Qualification Sandbox")
        self.geometry("1080x760")
        self.minsize(900, 620)
        self.messages = queue.Queue()
        self.busy = False
        self.last_report = None
        self.flash_receipt = None
        self.auto_trigger = None
        self.auto_config = None
        self.auto_waiting = None
        self.profile = tk.StringVar(value="Pico 2 W")
        self.port = tk.StringVar()
        self.debug_port = tk.StringVar()
        self.cycles = tk.StringVar(value="100")
        self.ssid = tk.StringVar()
        self.wifi_password = tk.StringVar()
        self.webrepl_password = tk.StringVar()
        self.dedicated = tk.BooleanVar()
        self.groups = {g: tk.BooleanVar(value=g in ("core", "project", "package", "wifi", "remote")) for g, _ in GROUPS}
        self.status = tk.StringVar(value="IDLE — select dedicated test hardware")
        self.protocol("WM_DELETE_WINDOW", self.close)
        self.build()
        self.refresh_ports()
        self.after(100, self.poll)
        self.after(1000, self.watch_usb)

    def build(self):
        self.columnconfigure(0, weight=1)
        self.rowconfigure(2, weight=1)
        header = ttk.Frame(self, padding=12)
        header.grid(row=0, column=0, sticky="ew")
        ttk.Label(header, text="Hardware qualification sandbox", font=("Segoe UI", 18, "bold")).pack(anchor="w")
        ttk.Label(header, text="Real board • production backends • isolated files • explicit flash consent").pack(anchor="w")
        setup = ttk.Frame(self, padding=(12, 0, 12, 8))
        setup.grid(row=1, column=0, sticky="ew")
        for i in (1, 3):
            setup.columnconfigure(i, weight=1)
        ttk.Label(setup, text="Board").grid(row=0, column=0, sticky="w")
        board = ttk.Combobox(setup, textvariable=self.profile, values=list(PROFILES), state="readonly")
        board.grid(row=0, column=1, sticky="ew", padx=5)
        board.bind("<<ComboboxSelected>>", self.board_changed)
        ttk.Label(setup, text="Cycles (1–100)").grid(row=0, column=2, sticky="w")
        ttk.Entry(setup, textvariable=self.cycles, width=8).grid(row=0, column=3, sticky="w")
        ttk.Label(setup, text="REPL COM").grid(row=1, column=0, sticky="w")
        self.port_box = ttk.Combobox(setup, textvariable=self.port, state="readonly")
        self.port_box.grid(row=1, column=1, sticky="ew", padx=5)
        ttk.Label(setup, text="Debug COM").grid(row=1, column=2, sticky="w")
        self.debug_box = ttk.Combobox(setup, textvariable=self.debug_port, state="readonly")
        self.debug_box.grid(row=1, column=3, sticky="ew", padx=5)
        self.refresh = ttk.Button(setup, text="Refresh ports", command=self.refresh_ports)
        self.refresh.grid(row=1, column=4)
        ttk.Label(setup, text="Wi-Fi SSID (optional)").grid(row=2, column=0, sticky="w")
        ttk.Entry(setup, textvariable=self.ssid).grid(row=2, column=1, sticky="ew", padx=5)
        ttk.Label(setup, text="Wi-Fi password").grid(row=2, column=2, sticky="w")
        ttk.Entry(setup, textvariable=self.wifi_password, show="*").grid(row=2, column=3, sticky="ew", padx=5)
        ttk.Label(setup, text="WebREPL password").grid(row=3, column=0, sticky="w")
        ttk.Entry(setup, textvariable=self.webrepl_password, show="*").grid(row=3, column=1, sticky="ew", padx=5)
        ttk.Checkbutton(setup, text="Dedicated idle board; I accept REPL interruption and temporary files",
                        variable=self.dedicated).grid(row=4, column=0, columnspan=5, sticky="w", pady=6)
        body = ttk.Panedwindow(self, orient=tk.HORIZONTAL)
        body.grid(row=2, column=0, sticky="nsew", padx=12)
        left = ttk.Frame(body, padding=8)
        right = ttk.Frame(body, padding=8)
        body.add(left, weight=1)
        body.add(right, weight=3)
        ttk.Label(left, text="Test groups", font=("Segoe UI", 12, "bold")).pack(anchor="w")
        self.group_checks = {}
        for group, title in GROUPS:
            cb = ttk.Checkbutton(left, text=title, variable=self.groups[group])
            cb.pack(anchor="w", pady=4)
            self.group_checks[group] = cb
        ttk.Label(left, text="Results", font=("Segoe UI", 12, "bold")).pack(anchor="w", pady=(18, 5))
        self.tree = ttk.Treeview(left, columns=("status",), show="tree headings", height=7)
        self.tree.heading("#0", text="Group")
        self.tree.heading("status", text="State")
        self.tree.column("#0", width=95)
        self.tree.column("status", width=110)
        self.tree.pack(fill="both", expand=True)
        for group, _ in GROUPS:
            self.tree.insert("", "end", iid=group, text=group, values=("NOT RUN",))
        tabs = ttk.Notebook(right)
        tabs.pack(fill="both", expand=True)
        log_frame = ttk.Frame(tabs)
        coverage_frame = ttk.Frame(tabs)
        tabs.add(log_frame, text="Execution log")
        tabs.add(coverage_frame, text="IDE command coverage")
        self.coverage = coverage = ttk.Treeview(coverage_frame, columns=("backend", "registration", "host", "ui"), show="tree headings")
        coverage.heading("#0", text="IDE command")
        coverage.heading("backend", text="Backend group")
        coverage.heading("registration", text="Registered")
        coverage.heading("host", text="Host command")
        coverage.heading("ui", text="Physical UI")
        coverage.column("#0", width=300)
        coverage.column("backend", width=105)
        coverage.column("ui", width=80)
        for item in command_catalogue():
            coverage.insert("", "end", iid=item["command"], text=item["title"],
                            values=(item["related_backend_group"] or "UNMAPPED", item["registration_status"],
                                    item["host_command_status"], item["ui_status"]))
        cs = ttk.Scrollbar(coverage_frame, command=coverage.yview)
        coverage.configure(yscrollcommand=cs.set)
        cs.pack(side="right", fill="y")
        coverage.pack(fill="both", expand=True)
        self.log = tk.Text(log_frame, wrap="word", state="disabled", font=("Consolas", 10))
        scroll = ttk.Scrollbar(log_frame, command=self.log.yview)
        self.log.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        self.log.pack(fill="both", expand=True)
        footer = ttk.Frame(self, padding=12)
        footer.grid(row=3, column=0, sticky="ew")
        self.run_button = ttk.Button(footer, text="Run selected tests", command=self.start)
        self.run_button.pack(side="left")
        self.auto_button = ttk.Button(footer, text="Arm plug-and-test", command=self.toggle_auto)
        self.auto_button.pack(side="left", padx=5)
        self.flash_button = ttk.Button(footer, text="Firmware / Flash", command=self.flash)
        self.flash_button.pack(side="left", padx=5)
        self.report_button = ttk.Button(footer, text="Open report", command=self.open_report, state="disabled")
        self.report_button.pack(side="left", padx=5)
        self.project_button = ttk.Button(footer, text="Open project folder", command=self.open_project, state="disabled")
        self.project_button.pack(side="left", padx=5)
        ttk.Button(footer, text="Regression matrix", command=self.open_matrix).pack(side="left", padx=5)
        ttk.Label(footer, textvariable=self.status).pack(side="right")
        self.board_changed()

    def board_changed(self, _event=None):
        wireless = PROFILES[self.profile.get()][1]
        for g in ("wifi", "remote"):
            self.group_checks[g].configure(state="normal" if wireless else "disabled")
            if not wireless:
                self.groups[g].set(False)

    def refresh_ports(self):
        try:
            ports = inventory()
            names = [p.device for p in ports]
            self.port_box.configure(values=names)
            self.debug_box.configure(values=[""] + names)
            for var in (self.port, self.debug_port):
                if var.get() not in names:
                    var.set("")
            self.append("USB interfaces:\n" + "\n".join(p.device + " — " + str(p.description)
                        for p in ports) if ports else "No physical USB interfaces detected.")
        except Exception as exc:
            self.append("Port enumeration failed: " + str(exc))

    def append(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", str(text) + "\n")
        self.log.see("end")
        self.log.configure(state="disabled")

    def set_busy(self, busy):
        self.busy = busy
        for button in (self.run_button, self.flash_button, self.refresh):
            button.configure(state="disabled" if busy or self.auto_trigger else "normal")
        self.auto_button.configure(state="disabled" if busy else "normal")

    def launch(self, action):
        if self.busy:
            return
        self.set_busy(True)
        self.status.set("RUNNING — do not unplug or close")
        def worker():
            try:
                self.messages.put(("done", action(lambda text: self.messages.put(("log", text)))))
            except Exception as exc:
                self.messages.put(("error", str(exc)))
        threading.Thread(target=worker, daemon=False).start()

    def toggle_auto(self):
        if self.busy:
            return
        if self.auto_trigger:
            self.disarm()
            return
        if not self.dedicated.get():
            messagebox.showwarning("Dedicated board", "Confirm dedicated idle hardware first.")
            return
        try:
            cycles = int(self.cycles.get())
            if not 1 <= cycles <= 100:
                raise ValueError("Cycles must be 1–100")
            enrollment = Enrollment.create(self.profile.get(), self.port.get(),
                                           self.debug_port.get(), inventory())
            wireless = PROFILES[enrollment.profile][1]
            if wireless and not 4 <= len(self.webrepl_password.get()) <= 9:
                raise ValueError("Enter the WebREPL test password (4–9 characters) before arming")
        except Exception as exc:
            messagebox.showerror("Cannot arm", str(exc))
            return
        if not messagebox.askyesno("Arm automatic qualification",
                "Only this enrolled USB board and interfaces will be tested. "
                "All applicable tests run automatically on stable connection/reconnection. "
                "This interrupts running code; use dedicated backed-up hardware. "
                "Flash is never automatic. Credentials remain in memory until disarmed."):
            return
        self.flash_receipt = None  # never attach a manual flash receipt to unattended runs
        self.auto_config = dict(profile=enrollment.profile, cycles=cycles, ssid=self.ssid.get(),
                                wifi_password=self.wifi_password.get(), webrepl_password=self.webrepl_password.get(),
                                dedicated=True, full_auto=True, enrollment=enrollment)
        self.wifi_password.set("")
        self.webrepl_password.set("")
        self.auto_trigger = PlugTrigger(enrollment)
        self.auto_button.configure(text="Disarm plug-and-test")
        self.set_busy(False)
        self.status.set("ARMED — waiting for enrolled USB board")
        self.append("Auto mode armed. No unknown board will be opened.")

    def disarm(self):
        self.auto_trigger = None
        self.auto_config = None
        self.auto_waiting = None
        self.auto_button.configure(text="Arm plug-and-test")
        self.set_busy(False)
        self.status.set("IDLE — automatic mode disarmed")

    def watch_usb(self):
        try:
            if self.auto_trigger and not self.busy:
                if not self.dedicated.get():
                    self.disarm()
                else:
                    ports = inventory()
                    pair = self.auto_trigger.observe(ports)
                    if pair:
                        port, debug_port = pair
                        groups, blocked, not_applicable = full_plan(self.auto_config["profile"], debug_port)
                        config = dict(self.auto_config, port=port, debug_port=debug_port, groups=groups,
                                      blocked_groups=blocked, not_applicable_groups=not_applicable)
                        self.port.set(port)
                        self.debug_port.set(debug_port)
                        for group, _ in GROUPS:
                            status = "BLOCKED" if group in blocked else "NOT APPLICABLE" if group in not_applicable else "NOT RUN"
                            self.tree.item(group, values=(status,))
                        self.append("Enrolled board detected — starting complete automatic test plan.")
                        self.launch(lambda emit: run_sandbox(config, emit))
                    elif not self.auto_trigger.latched:
                        self.status.set("ARMED — waiting for enrolled USB board")
        except Exception as exc:
            self.append("USB monitor error: " + str(exc))
            self.disarm()
        finally:
            self.after(1000, self.watch_usb)

    def start(self):
        if self.auto_trigger:
            return
        if not self.dedicated.get():
            messagebox.showwarning("Dedicated board", "Confirm this is a dedicated idle test board.")
            return
        groups = [g for g, var in self.groups.items() if var.get()]
        if "debug" in groups and "core" not in groups:
            groups.append("core")
        if "remote" in groups and "wifi" not in groups:
            groups.append("wifi")
        if self.flash_receipt and "core" not in groups:
            messagebox.showwarning("Flash evidence", "Select the core group to qualify the pending flash.")
            return
        config = dict(profile=self.profile.get(), port=self.port.get(), debug_port=self.debug_port.get(),
                      cycles=self.cycles.get(), ssid=self.ssid.get(), wifi_password=self.wifi_password.get(),
                      webrepl_password=self.webrepl_password.get(), dedicated=True, groups=groups)
        if self.flash_receipt is not None:
            config["flash_receipt"] = self.flash_receipt
            self.flash_receipt = None  # consume once; no stale automatic promotion
        # Credentials not persisted; clear fields after taking the in-memory snapshot.
        self.wifi_password.set("")
        self.webrepl_password.set("")
        for group, _ in GROUPS:
            self.tree.item(group, values=("NOT RUN" if group in groups else "NOT SELECTED",))
        self.launch(lambda emit: run_sandbox(config, emit))

    def flash(self):
        if self.auto_trigger:
            return
        if not self.dedicated.get():
            messagebox.showwarning("Dedicated board", "Confirm the board is dedicated and backed up first.")
            return
        profile, port = self.profile.get(), self.port.get()
        self.flash_receipt = None
        if profile != "ESP32-S3":
            image = filedialog.askopenfilename(title="Board-specific Pico UF2",
                                               filetypes=[("UF2 firmware", "*.uf2")])
            if not image:
                return
            sha = simpledialog.askstring("Firmware integrity", "Enter the independently obtained SHA-256:")
            if sha is None:
                return
            try:
                result = inspect_pico_uf2(profile, image, sha)
            except Exception as exc:
                messagebox.showerror("UF2 preflight failed", str(exc))
                return
            self.append("UF2 preflight passed: " + result["firmware_sha256"])
            messagebox.showinfo("Pico UF2 — manual flash",
                "Image hash and silicon family validated. Confirm exact W/non-W variant from the release source. "
                "Disconnect other Pico boards and use BOOTSEL to copy the verified UF2 manually. "
                "Recheck its hash before copying. Run qualification after reboot. "
                "No flash verification or physical PASS is inferred from this preflight.")
            return
        image = filedialog.askopenfilename(title="Board-specific ESP32-S3 firmware", filetypes=[("Firmware", "*.bin")])
        if not image:
            return
        sha = simpledialog.askstring("Firmware integrity", "Enter the publisher's SHA-256 for this exact image:")
        if sha is None:
            return
        offset = simpledialog.askstring("Flash address", "Enter documented image offset (hex; check release instructions):")
        if offset is None:
            return
        confirm = simpledialog.askstring("Destructive flash",
            "This can overwrite firmware and device data. Verify board, backup and image.\nType FLASH " + port)
        if confirm != "FLASH " + port:
            return
        def perform(emit):
            result = flash_esp(profile, port, image, sha, offset, confirm, emit, dedicated=True)
            REPORT.mkdir(parents=True, exist_ok=True)
            import uuid
            path = REPORT / ("flash-" + uuid.uuid4().hex + ".json")
            path.write_text(json.dumps(result, indent=2), encoding="utf-8")
            return result, path
        self.launch(perform)

    def poll(self):
        try:
            while True:
                event, value = self.messages.get_nowait()
                if event == "log":
                    self.append(value)
                elif event == "error":
                    self.append("ERROR: " + value)
                    self.status.set("FAIL")
                    self.set_busy(False)
                    if self.auto_trigger:
                        self.append("Auto run failed before report completion. Reconnect to retry or disarm.")
                elif event == "done":
                    report, self.last_report = value
                    if report.get("status") == "FLASH VERIFIED":
                        self.flash_receipt = report
                        self.append("Flash receipt retained for next manual core run. Refresh COM ports and test the same board.")
                    for group, status in report.get("groups", {}).items():
                        self.tree.item(group, values=(status,))
                    for item in report.get("ide_commands", []):
                        self.coverage.item(item["command"], values=(item["related_backend_group"] or "UNMAPPED",
                                           item.get("registration_status", "NOT RUN"),
                                           item.get("host_command_status", "NOT RUN"), item["ui_status"]))
                    self.status.set(report.get("overall", report["status"]))
                    if self.auto_trigger:
                        self.append("Automatic run finished. Unplug and reconnect the enrolled board to repeat.")
                    self.report_button.configure(state="normal")
                    self.project_button.configure(state="normal" if (self.last_report.parent / "project").is_dir() else "disabled")
                    self.set_busy(False)
        except queue.Empty:
            pass
        self.after(100, self.poll)

    def open_matrix(self):
        if self.busy:
            messagebox.showwarning("Run in progress", "Open the matrix after the current run finishes.")
            return
        try:
            _, page = write_dashboard()
            webbrowser.open(page.resolve().as_uri())
        except Exception as exc:
            messagebox.showerror("Matrix failed", str(exc))

    def open_report(self):
        if self.last_report:
            webbrowser.open(Path(self.last_report).resolve().as_uri())

    def open_project(self):
        if self.last_report:
            folder = self.last_report.parent / "project"
            if folder.is_dir():
                webbrowser.open(folder.resolve().as_uri())

    def close(self):
        if self.busy:
            messagebox.showwarning("Run in progress", "Wait for cleanup or flash completion before closing.")
        else:
            self.auto_config = None
            self.auto_trigger = None
            self.destroy()


if __name__ == "__main__":
    Sandbox().mainloop()
