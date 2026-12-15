# ⚡ Stremio Turbo — Android TV & PC Speed Unlocker

Suite liviana y sin dependencias para acelerar **Stremio en Android TV** tanto en **P2P (torrents sin Debrid)** como en **AllDebrid / Debrid (HTTPS multi-conexión)**.

## Contenido del repositorio

| Carpeta / Archivo | Qué incluye |
|---|---|
| `releases/StremioTurboUnlocker.apk` | **APK nativo para Android TV** (52 KB, Android 7.0+, Leanback + control remoto) que destraba los límites P2P de Stremio directo en el TV **sin root y sin PC**. |
| `android-tv-apk/` | Código fuente completo en Java/Android SDK + script `build-apk.ps1` para recompilar el APK. |
| `pc-proxy/` | **Proxy acelerador multi-conexión (Node.js)** para Torrentio + AllDebrid en red local + **Destrabador P2P para Stremio PC** (`destrabar-stremio-pc.bat`). |

---

## 1. APK nativo para Android TV (P2P sin Debrid, sin PC)

1. Descargá `releases/StremioTurboUnlocker.apk` y pasalo a tu Android TV (por USB o **Send Files to TV**).
2. Instalalo y abrí **Stremio Turbo** con el control remoto.
3. Elegí un perfil (**⚡ Turbo TV**, **🚀 Sin Límite**, **🔥 Extremo** o ajuste manual de conexiones / MB/s / caché).
4. Tocá **▶ Abrir Stremio y Destrabar Automáticamente**: abre Stremio (`com.stremio.one`), espera a que inicie `127.0.0.1:11470` y aplica los límites nuevos vía `POST /settings`.

---

## 2. Destrabador P2P en PC (usar tu PC como servidor de torrents del TV)

1. Entrá a `pc-proxy/` y ejecutá **`destrabar-stremio-pc.bat`** (clic derecho → *Ejecutar como administrador* para abrir el puerto `11470` en tu red privada).
2. Elegí el perfil sin límite (`400` conexiones, `100 MB/s`, `10 GB` de caché).
3. Dejá Stremio abierto en tu PC y en **Stremio Android TV → Ajustes → Servidor → URL del servidor** poné `http://IP-DE-TU-PC:11470`.

---

## 3. Proxy Multi-Conexión LAN para Torrentio + AllDebrid (PC)

Acelera enlaces HTTPS de AllDebrid abriendo **12–16 conexiones paralelas** (`HTTP Range`) con **256–512 MB de buffer en RAM** en tu PC, y detecta automáticamente tu Torrentio + AllDebrid desde tu Stremio instalado en Windows.

1. (Una sola vez) Clic derecho en `pc-proxy/abrir-firewall.bat` → *Ejecutar como administrador* (puerto `7788` en red privada).
2. Hacé doble clic en `pc-proxy/iniciar.bat` → se abre el panel en `http://localhost:7788`.
3. Confirmá el addon detectado y tocá **Instalar directo en mi cuenta** (o **Abrir en Stremio PC**).
4. En tu Android TV elegí cualquier enlace marcado con **⚡**.

### Tests incluidos
```bash
cd pc-proxy
node test-engine.js
```

---

## Compilar el APK desde el código fuente

Requiere JDK 17 (`JAVA_HOME`) y Android SDK con `platforms;android-34` y `build-tools;34.0.0` (`ANDROID_SDK_ROOT`):

```powershell
cd android-tv-apk
powershell -ExecutionPolicy Bypass -File .\build-apk.ps1
```
