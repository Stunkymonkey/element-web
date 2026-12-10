/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";
import type { BrowserWindow } from "electron";

import { getConfig } from "./config.js";

// `vi.mock` factories are hoisted above top-level constants, so anything they reference must be hoisted too.
const { FakeImage, storeGet, pngToIco } = vi.hoisted(() => {
    /** Stands in for a NativeImage, remembering where it came from. */
    class FakeImage {
        public constructor(
            public readonly source: string,
            public readonly size = 4,
        ) {}
        public resize({ width }: { width: number }): FakeImage {
            return new FakeImage(this.source, width);
        }
        public toBitmap(): Buffer {
            return Buffer.alloc(this.size * this.size * 4);
        }
        public toPNG(): Buffer {
            return Buffer.from(this.source);
        }
    }
    return {
        FakeImage,
        storeGet: vi.fn(),
        pngToIco: vi.fn(async () => Buffer.from("ico")),
    };
});

vi.mock("electron", () => ({
    Tray: vi.fn(
        class {
            public setToolTip = vi.fn();
            public setContextMenu = vi.fn();
            public setImage = vi.fn();
            public on = vi.fn();
            public destroy = vi.fn();
        },
    ),
    Menu: {
        buildFromTemplate: vi.fn(),
    },
    nativeImage: {
        createFromPath: vi.fn((path: string) => new FakeImage(path)),
        createFromDataURL: vi.fn((url: string) => new FakeImage(url)),
        createFromBuffer: vi.fn(() => new FakeImage("badge", 16)),
        createFromBitmap: vi.fn((_buffer: Buffer, { width }: { width: number }) => new FakeImage("badged", width)),
    },
    app: {
        isPackaged: true,
        getPath: vi.fn(() => "/tmp"),
    },
}));

vi.mock("./icon.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./icon.js")>()),
    getIconPath: vi.fn(
        async ({ monochrome, format }: { monochrome?: boolean; format?: string } = {}) =>
            `${monochrome ? "monochrome" : "colour"}.${format ?? (process.platform === "win32" ? "ico" : "png")}`,
    ),
}));
vi.mock("./config.js");
vi.mock("./store.js", () => ({ default: { instance: { get: storeGet } } }));
vi.mock("png-to-ico", () => ({ default: pngToIco }));
vi.mock("node:fs/promises", () => ({ writeFile: vi.fn() }));

type TrayModule = typeof import("./tray.js");

describe("tray", () => {
    let tray: TrayModule;
    let Tray: typeof import("electron").Tray;
    const mainWindow = {
        setIcon: vi.fn(),
        webContents: { on: vi.fn() },
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        vi.mocked(getConfig).mockReturnValue({ brand: "ChatApp", help_url: "HELP_URL", web_base_url: "WEB_BASE_URL" });
        storeGet.mockReturnValue(false);
        global.mainWindow = mainWindow as unknown as BrowserWindow;
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");

        // The tray module keeps its state between calls, so load a fresh copy for every test
        vi.resetModules();
        ({ Tray } = await import("electron"));
        tray = await import("./tray.js");
    });

    function getTray(): InstanceType<typeof Tray> & { setImage: ReturnType<typeof vi.fn> } {
        return vi.mocked(Tray).mock.instances[0] as InstanceType<typeof Tray> & {
            setImage: ReturnType<typeof vi.fn>;
        };
    }

    /** The source of the image passed to the latest `setImage` call on the tray. */
    function lastTrayImage(): string | undefined {
        return (getTray().setImage.mock.lastCall?.[0] as InstanceType<typeof FakeImage> | undefined)?.source;
    }

    async function updateFavicon(favicons: string[]): Promise<void> {
        const listener = mainWindow.webContents.on.mock.calls.find(([event]) => event === "page-favicon-updated")![1];
        await listener({}, favicons);
    }

    function enableMonochrome(enabled = true): void {
        storeGet.mockImplementation((key: string) => (key === "monochromeTrayIcon" ? enabled : undefined));
    }

    describe("create", () => {
        it("should use config.brand", async () => {
            // The tray is disabled on macOS so test under win32
            vi.spyOn(process, "platform", "get").mockReturnValue("win32");
            await tray.create();
            expect(getTray().setToolTip).toHaveBeenCalledWith("ChatApp");
        });

        it("should not create a tray on macOS", async () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
            await tray.create();
            expect(tray.hasTray()).toBe(false);
        });

        it("should use the coloured icon by default", async () => {
            await tray.create();
            expect(vi.mocked(Tray).mock.calls[0][0]).toEqual(new FakeImage("colour.png"));
        });

        it("should use the monochrome icon when enabled", async () => {
            enableMonochrome();
            await tray.create();
            expect(vi.mocked(Tray).mock.calls[0][0]).toEqual(new FakeImage("monochrome.png"));
        });
    });

    describe("coloured icon", () => {
        beforeEach(async () => {
            await tray.create();
        });

        it("should show the favicon with the notification badge", async () => {
            await updateFavicon(["data:favicon"]);
            expect(lastTrayImage()).toBe("data:favicon");
            expect(mainWindow.setIcon).toHaveBeenCalledWith(new FakeImage("data:favicon"));
        });

        it("should go back to the default icon when the favicon is removed", async () => {
            await updateFavicon(["data:favicon"]);
            await updateFavicon([]);
            expect(lastTrayImage()).toBe("colour.png");
        });

        it("should ignore the badge sent for the monochrome icon", async () => {
            await tray.setBadge(Buffer.from("png"));
            expect(getTray().setImage).not.toHaveBeenCalled();
        });

        it("should convert the favicon to ico on Windows", async () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("win32");
            await updateFavicon(["data:favicon"]);
            expect(pngToIco).toHaveBeenCalled();
            expect(lastTrayImage()).toBe("/tmp/win32_element_icon.ico");
            // The window gets an overlay icon on Windows instead
            expect(mainWindow.setIcon).not.toHaveBeenCalled();
        });
    });

    describe("monochrome icon", () => {
        beforeEach(async () => {
            enableMonochrome();
            await tray.create();
        });

        it("should not be replaced by the coloured favicon", async () => {
            await updateFavicon(["data:favicon"]);
            expect(lastTrayImage()).toBe("monochrome.png");
            // The window icon still shows the favicon
            expect(mainWindow.setIcon).toHaveBeenCalledWith(new FakeImage("data:favicon"));
        });

        it("should draw the notification badge on the icon", async () => {
            await tray.setBadge(Buffer.from("png"));
            expect(lastTrayImage()).toBe("badged");
            expect(getTray().setImage.mock.lastCall![0].size).toBe(32);
        });

        it("should remove the notification badge", async () => {
            await tray.setBadge(Buffer.from("png"));
            await tray.setBadge(null);
            expect(lastTrayImage()).toBe("monochrome.png");
        });

        it("should keep the badge when the favicon changes afterwards", async () => {
            await tray.setBadge(Buffer.from("png"));
            await updateFavicon(["data:favicon"]);
            expect(lastTrayImage()).toBe("badged");
        });

        it("should switch back to the favicon when turned off", async () => {
            await updateFavicon(["data:favicon"]);
            enableMonochrome(false);
            await tray.refreshIcon();
            expect(lastTrayImage()).toBe("data:favicon");
        });

        it("should convert the badged icon to ico on Windows", async () => {
            vi.spyOn(process, "platform", "get").mockReturnValue("win32");
            await tray.setBadge(Buffer.from("png"));
            expect(pngToIco).toHaveBeenCalled();
            expect(lastTrayImage()).toBe("/tmp/win32_element_icon.ico");
        });

        it("should apply a badge received before the tray was created", async () => {
            tray.destroy();
            vi.mocked(Tray).mockClear();
            await tray.setBadge(Buffer.from("png"));
            await tray.create();
            expect(lastTrayImage()).toBe("badged");
        });
    });
});
