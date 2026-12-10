/*
Copyright 2024-2025 New Vector Ltd.
Copyright 2017 Karl Glatz <karl@glatz.biz>
Copyright 2017 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { app, Tray, Menu, nativeImage, type NativeImage } from "electron";
import { v5 as uuidv5 } from "uuid";
import { writeFile } from "node:fs/promises";
import pngToIco from "png-to-ico";
import path from "node:path";

import { _t } from "./language-helper.js";
import { getBuildConfig } from "./build-config.js";
import { drawBadgeOnBitmap, getIconPath } from "./icon.js";
import { getConfig } from "./config.js";
import Store from "./store.js";

// This hardcoded uuid is an arbitrary v4 uuid generated on https://www.uuidgenerator.net/version4
const UUID_NAMESPACE = "9fc9c6a0-9ffe-45c9-9cd7-5639ae38b232";

// Size in pixels of the monochrome tray icon when a badge is drawn on it, and of the badge itself.
// The badge sent by the web app is 16x16 (see BadgeOverlayRenderer), so it is drawn without scaling.
const BADGED_ICON_SIZE = 32;
const BADGE_SIZE = 16;

let trayIcon: Tray | null = null;
/** The default coloured icon. */
let colourIcon: NativeImage | null = null;
/** The latest favicon of the web app: the coloured icon with the notification badge drawn on it. */
let faviconImage: NativeImage | null = null;
/** The latest notification badge sent by the web app, without any icon behind it. See badge.ts */
let badgeImage: NativeImage | null = null;
/** Icon updates queued after each other, see {@link refreshIcon}. */
let iconUpdates: Promise<void> = Promise.resolve();

export function hasTray(): boolean {
    return trayIcon !== null;
}

export function destroy(): void {
    if (trayIcon) {
        trayIcon.destroy();
        trayIcon = null;
    }
}

/**
 * Whether the user chose the monochrome tray icon.
 */
export function isMonochrome(): boolean {
    return Store.instance?.get("monochromeTrayIcon") ?? false;
}

// Windows likes ico's too much.
async function toWindowsIcon(image: NativeImage): Promise<NativeImage> {
    try {
        const icoPath = path.join(app.getPath("temp"), "win32_element_icon.ico");
        await writeFile(icoPath, await pngToIco(image.toPNG()));
        return nativeImage.createFromPath(icoPath);
    } catch (e) {
        console.error("Failed to make win32 ico", e);
        return image;
    }
}

async function getMonochromeIcon(): Promise<NativeImage> {
    if (!badgeImage) {
        return nativeImage.createFromPath(await getIconPath({ monochrome: true }));
    }

    const base = nativeImage
        .createFromPath(await getIconPath({ monochrome: true, format: "png" }))
        .resize({ width: BADGED_ICON_SIZE, height: BADGED_ICON_SIZE, quality: "best" });
    const badge = badgeImage.resize({ width: BADGE_SIZE, height: BADGE_SIZE, quality: "best" });
    const bitmap = drawBadgeOnBitmap(base.toBitmap(), BADGED_ICON_SIZE, badge.toBitmap(), BADGE_SIZE);
    const image = nativeImage.createFromBitmap(bitmap, { width: BADGED_ICON_SIZE, height: BADGED_ICON_SIZE });
    return process.platform === "win32" ? toWindowsIcon(image) : image;
}

async function getTrayImage(): Promise<NativeImage | null> {
    if (isMonochrome()) {
        return getMonochromeIcon();
    }
    if (faviconImage) {
        return process.platform === "win32" ? toWindowsIcon(faviconImage) : faviconImage;
    }
    return colourIcon;
}

async function updateIcon(): Promise<void> {
    if (!trayIcon) return;
    try {
        const image = await getTrayImage();
        if (image) trayIcon?.setImage(image);
    } catch (e) {
        console.error("Failed to update tray icon", e);
    }
}

/**
 * Updates the tray icon to match the current setting and notification state.
 *
 * The coloured icon shows the favicon of the web app, which already contains the notification badge.
 * The monochrome icon cannot use the favicon, so the badge is drawn onto it here instead.
 */
export function refreshIcon(): Promise<void> {
    // Run updates one after another, so a slow update cannot overwrite a newer one
    // and only one update at a time writes the temporary .ico file on Windows.
    iconUpdates = iconUpdates.then(updateIcon);
    return iconUpdates;
}

/**
 * Sets the notification badge shown on the monochrome tray icon.
 * @param image - PNG image of the badge, or null to remove it.
 */
export function setBadge(image: Buffer | null): Promise<void> {
    badgeImage = image ? nativeImage.createFromBuffer(Buffer.from(image)) : null;
    return isMonochrome() ? refreshIcon() : Promise.resolve();
}

function toggleWin(): void {
    if (global.mainWindow?.isVisible() && !global.mainWindow.isMinimized() && global.mainWindow.isFocused()) {
        global.mainWindow.hide();
    } else {
        if (global.mainWindow?.isMinimized()) global.mainWindow.restore();
        if (!global.mainWindow?.isVisible()) global.mainWindow?.show();
        global.mainWindow?.focus();
    }
}

export async function create(): Promise<void> {
    // no trays on darwin
    if (process.platform === "darwin" || trayIcon) return;
    const defaultIcon = nativeImage.createFromPath(await getIconPath());
    colourIcon = defaultIcon;
    // Start with the plain icon, any badge is added by the refreshIcon call below
    const initialIcon = isMonochrome()
        ? nativeImage.createFromPath(await getIconPath({ monochrome: true }))
        : defaultIcon;

    const buildConfig = getBuildConfig();
    if (process.platform === "win32" && app.isPackaged && buildConfig.windowsCertSubjectName) {
        // Providing a GUID lets Windows be smarter about maintaining user's tray preferences
        // https://github.com/electron/electron/pull/21891
        // We generate the GUID in a custom arbitrary namespace and use the subject name & userData path
        // to differentiate different app builds on the same system.
        const guid = uuidv5(`${buildConfig.windowsCertSubjectName}:${app.getPath("userData")}`, UUID_NAMESPACE);
        trayIcon = new Tray(initialIcon, guid);
    } else {
        trayIcon = new Tray(initialIcon);
    }

    trayIcon.setToolTip(getConfig().brand);
    initApplicationMenu();
    trayIcon.on("click", toggleWin);

    // See also, badge.ts
    let lastFavicon: string | null = null;
    global.mainWindow?.webContents.on("page-favicon-updated", async function (ev, favicons) {
        if (!favicons || favicons.length <= 0 || !favicons[0].startsWith("data:")) {
            if (lastFavicon !== null) {
                global.mainWindow?.setIcon(defaultIcon);
                faviconImage = null;
                lastFavicon = null;
                await refreshIcon();
            }
            return;
        }

        // No need to change, shortcut
        if (favicons[0] === lastFavicon) return;
        lastFavicon = favicons[0];

        faviconImage = nativeImage.createFromDataURL(favicons[0]);
        // On Windows the window gets an overlay icon instead, see badge.ts
        if (process.platform !== "win32") {
            global.mainWindow?.setIcon(faviconImage);
        }
        await refreshIcon();
    });

    global.mainWindow?.webContents.on("page-title-updated", function (ev, title) {
        trayIcon?.setToolTip(title);
    });

    if (isMonochrome() && badgeImage) {
        await refreshIcon();
    }
}

export function initApplicationMenu(): void {
    if (!trayIcon) {
        return;
    }

    const contextMenu = Menu.buildFromTemplate([
        {
            label: _t("action|show_hide"),
            click: toggleWin,
        },
        { type: "separator" },
        {
            label: _t("action|quit"),
            click: function (): void {
                app.quit();
            },
        },
    ]);

    trayIcon.setContextMenu(contextMenu);
}
