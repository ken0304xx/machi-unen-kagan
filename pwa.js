(() => {
    const saveButton = document.getElementById("offline-save-button");
    const progress = document.getElementById("offline-progress");
    const statusText = document.getElementById("offline-status");
    if (!saveButton || !progress || !statusText) return;

    let registration;
    let isSaving = false;

    function formatMiB(bytes) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    }

    function getServiceWorker() {
        return navigator.serviceWorker.controller ||
            (registration && registration.active);
    }

    function sendMessage(message) {
        return new Promise((resolve, reject) => {
            const worker = getServiceWorker();
            if (!worker) {
                reject(new Error("Service Workerがまだ起動していません。ページを再読み込みしてください。"));
                return;
            }

            const channel = new MessageChannel();
            channel.port1.onmessage = (event) => {
                channel.port1.close();
                if (event.data && event.data.type === "error") {
                    reject(new Error(event.data.message));
                } else {
                    resolve(event.data);
                }
            };
            worker.postMessage(message, [channel.port2]);
        });
    }

    async function updateCacheStatus() {
        const result = await sendMessage({ type: "GET_CACHE_STATUS" });
        const { totalCount, totalBytes, cachedCount, cachedBytes } = result.status;
        progress.max = totalCount;
        progress.value = cachedCount;
        progress.hidden = cachedCount === totalCount;
        if (cachedCount === totalCount) {
            statusText.textContent = `全リソース保存済み（${formatMiB(totalBytes)}）。オフラインで利用できます。`;
        } else {
            statusText.textContent =
                `保存済み ${cachedCount}/${totalCount}（${formatMiB(cachedBytes)}）。全保存には約${formatMiB(totalBytes)}必要です。`;
        }
        saveButton.disabled = isSaving;
        saveButton.textContent = cachedCount === totalCount ? "保存状態を確認" : "オフライン用に保存";
        return result.status;
    }

    async function downloadAll() {
        if (isSaving) return;
        isSaving = true;
        saveButton.disabled = true;
        progress.hidden = false;

        let wakeLock;
        try {
            const initialStatus = await updateCacheStatus();
            const missingBytes = initialStatus.totalBytes - initialStatus.cachedBytes;
            if (missingBytes === 0) return;

            if (navigator.storage && navigator.storage.persist) {
                const persisted = await navigator.storage.persist();
                if (!persisted && !window.confirm(
                    "このブラウザーでは保存データが自動削除される可能性があります。それでも続けますか？"
                )) {
                    return;
                }
            }

            if (navigator.storage && navigator.storage.estimate) {
                const estimate = await navigator.storage.estimate();
                if (estimate.quota !== undefined && estimate.usage !== undefined &&
                    estimate.quota - estimate.usage < missingBytes) {
                    throw new Error(
                        `空き容量が不足しています。約${formatMiB(missingBytes)}必要です。`
                    );
                }
            }

            if (navigator.wakeLock && navigator.wakeLock.request) {
                try {
                    wakeLock = await navigator.wakeLock.request("screen");
                } catch (error) {
                    console.warn("Could not keep the screen awake during offline download:", error);
                }
            }

            const manifestResponse = await fetch("./asset-manifest.json", { cache: "no-store" });
            if (!manifestResponse.ok) {
                throw new Error(`素材一覧を取得できませんでした（HTTP ${manifestResponse.status}）。`);
            }
            const manifest = await manifestResponse.json();
            let completed = 0;
            progress.max = manifest.assets.length;
            progress.value = completed;

            for (const asset of manifest.assets) {
                await sendMessage({ type: "CACHE_ASSET", url: asset.url });
                completed += 1;
                progress.value = completed;
                statusText.textContent =
                    `保存中 ${completed}/${manifest.assets.length}（${Math.floor(completed / manifest.assets.length * 100)}%）。ページを閉じずにお待ちください。`;
            }

            await updateCacheStatus();
        } catch (error) {
            console.error("Offline resource download failed:", error);
            statusText.textContent =
                `保存に失敗しました: ${error.message} 保存済みの素材は残ります。通信・空き容量を確認して再試行してください。`;
            progress.hidden = false;
        } finally {
            if (wakeLock) {
                try {
                    await wakeLock.release();
                } catch (error) {
                    console.warn("Could not release the screen wake lock:", error);
                }
            }
            isSaving = false;
            saveButton.disabled = false;
        }
    }

    saveButton.addEventListener("click", downloadAll);

    async function initialize() {
        if (!window.isSecureContext || !("serviceWorker" in navigator)) {
            statusText.textContent = "オフライン保存にはHTTPSで開く必要があります。";
            return;
        }

        try {
            registration = await navigator.serviceWorker.register("./sw.js", {
                updateViaCache: "none"
            });
            try {
                await registration.update();
            } catch (error) {
                console.warn("Could not check for a PWA update:", error);
            }
            await navigator.serviceWorker.ready;
            await updateCacheStatus();
        } catch (error) {
            console.error("PWA initialization failed:", error);
            statusText.textContent = `PWAを準備できませんでした: ${error.message}`;
        }
    }

    initialize();
})();
