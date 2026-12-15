$ErrorActionPreference = "Stop"

$ProjectDir = $PSScriptRoot
$JdkDir = $env:JAVA_HOME
$SdkDir = if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { $env:ANDROID_HOME }

if (-not $JdkDir -or -not (Test-Path "$JdkDir\bin\javac.exe")) {
    throw "Defini JAVA_HOME apuntando a un JDK 17+ valido."
}
if (-not $SdkDir -or -not (Test-Path "$SdkDir\platforms\android-34\android.jar")) {
    throw "Defini ANDROID_SDK_ROOT (o ANDROID_HOME) con platforms;android-34 y build-tools;34.0.0 instalados."
}

$BuildTools = "$SdkDir\build-tools\34.0.0"
$AndroidJar = "$SdkDir\platforms\android-34\android.jar"

$env:PATH = "$JdkDir\bin;$BuildTools;$env:PATH"

$BuildDir   = "$ProjectDir\build"
$GenDir     = "$BuildDir\gen"
$ClassesDir = "$BuildDir\classes"
$DexDir     = "$BuildDir\dex"

if (Test-Path $BuildDir) { Remove-Item -Recurse -Force $BuildDir }
New-Item -ItemType Directory -Force -Path $GenDir, $ClassesDir, $DexDir | Out-Null

Write-Host "[1/6] Compilando recursos con aapt2..."
& "$BuildTools\aapt2.exe" compile --dir "$ProjectDir\res" -o "$BuildDir\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile fallo" }

Write-Host "[2/6] Enlazando manifiesto y recursos..."
& "$BuildTools\aapt2.exe" link `
    -o "$BuildDir\unaligned.apk" `
    -I "$AndroidJar" `
    --manifest "$ProjectDir\AndroidManifest.xml" `
    --java "$GenDir" `
    --min-sdk-version 24 `
    --target-sdk-version 34 `
    --auto-add-overlay `
    "$BuildDir\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link fallo" }

Write-Host "[3/6] Compilando codigo Java..."
$javaFiles = @()
$javaFiles += Get-ChildItem -Path "$ProjectDir\src" -Recurse -Filter "*.java" | Select-Object -ExpandProperty FullName
$javaFiles += Get-ChildItem -Path "$GenDir" -Recurse -Filter "*.java" | Select-Object -ExpandProperty FullName

& "$JdkDir\bin\javac.exe" -encoding UTF-8 -source 11 -target 11 -classpath "$AndroidJar" -d "$ClassesDir" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac fallo" }

Write-Host "[4/6] Generando bytecode Dalvik (classes.dex) con d8..."
$classFiles = Get-ChildItem -Path "$ClassesDir" -Recurse -Filter "*.class" | Select-Object -ExpandProperty FullName
& "$BuildTools\d8.bat" --min-api 24 --lib "$AndroidJar" --output "$DexDir" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 fallo" }

Write-Host "[5/6] Empaquetando classes.dex y alineando APK..."
& "$JdkDir\bin\jar.exe" uf "$BuildDir\unaligned.apk" -C "$DexDir" classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar uf fallo" }

& "$BuildTools\zipalign.exe" -p -f 4 "$BuildDir\unaligned.apk" "$BuildDir\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign fallo" }

$Keystore = "$ProjectDir\stremio-turbo.keystore"
if (-not (Test-Path $Keystore)) {
    Write-Host "      Creando keystore de firma local..."
    & "$JdkDir\bin\keytool.exe" -genkeypair -v `
        -keystore "$Keystore" `
        -alias stremioturbo `
        -keyalg RSA -keysize 2048 -validity 10000 `
        -storepass stremioturbo -keypass stremioturbo `
        -dname "CN=Stremio Turbo, OU=TV, O=Local, C=AR"
    if ($LASTEXITCODE -ne 0) { throw "keytool fallo" }
}

Write-Host "[6/6] Firmando y verificando StremioTurboUnlocker.apk..."
$OutApk = "$ProjectDir\StremioTurboUnlocker.apk"
& "$BuildTools\apksigner.bat" sign `
    --ks "$Keystore" `
    --ks-key-alias stremioturbo `
    --ks-pass pass:stremioturbo `
    --key-pass pass:stremioturbo `
    --out "$OutApk" `
    "$BuildDir\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner sign fallo" }

& "$BuildTools\apksigner.bat" verify --verbose "$OutApk"
if ($LASTEXITCODE -ne 0) { throw "apksigner verify fallo" }

Write-Host "`n[EXITO] APK generado: $OutApk"
