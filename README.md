# HarmoniKey — análisis armónico para DJs

Aplicación web (100 % local, sin servidor) para preparar bibliotecas de música para mezcla armónica.
Funciona abriendo `index.html` en Chrome, Edge, Firefox o Safari; ningún audio sale del equipo.

## Funciones

| Función | Detalle |
|---|---|
| **Detección de tonalidad** | Cromagrama por picos espectrales con estimación de afinación + correlación con perfiles tonales (24 tonalidades). Muestra confianza y alternativas. |
| **Notaciones** | Camelot (8A), musical (Am), Open Key (1m) o Camelot + musical. |
| **BPM** | Flujo espectral + autocorrelación con refinamiento por múltiplos del periodo: detecta BPM decimales (p. ej. 122,5) y resuelve doble/mitad de tempo. |
| **Nivel de energía 1–10** | Global y por sección (sonoridad, densidad rítmica, brillo, graves y tempo). |
| **Cue points automáticos** | Hasta 8 por pista, alineados a la rejilla de compases y frases (8/16 compases), etiquetados *Intro / Drop / Breakdown / Outro*. Se pueden añadir (ajustados al beat) y borrar. |
| **Rueda armónica** | Interactiva: muestra cuántas pistas hay en cada tonalidad, resalta las compatibles con la pista seleccionada y filtra al hacer clic. |
| **Sugerencias de mezcla** | Para la pista seleccionada: pistas compatibles por tonalidad (misma, ±1, relativa, energy boost +2, +1 semitono, diagonal), BPM (incl. doble/mitad) y energía. |
| **Mix Builder** | Ordena un set automáticamente para la mejor progresión armónica con curva de energía (ascendente, ola o libre), puntúa cada transición, gráfico de energía, arrastrar para reordenar. |
| **Pitch** | Simula el pitch del plato (±8 %, sin key-lock) y muestra la nueva tonalidad y BPM resultantes. |
| **Escritura de tags** | MP3 (ID3v2.3/2.4): tonalidad (TKEY), BPM (TBPM), comentario con plantilla (`{camelot} - Energy {energy}`) y prefijo opcional en el título. |
| **Exportación** | CSV, M3U8, **rekordbox XML** (BPM, rejilla, tonalidad y hot cues) y copia de seguridad JSON. |

## Procesamiento masivo

Pensado para bibliotecas de miles de pistas:

- **+ Carpeta** importa carpetas completas con subcarpetas (también arrastrando carpetas a la ventana).
- **Cola de análisis en paralelo** con varios Web Workers (configurable en Ajustes). Barra de progreso con tiempo por pista y tiempo restante, pausar/reanudar/cancelar.
- **Caché persistente (IndexedDB)**: las pistas ya analizadas no se vuelven a analizar (se reconocen por nombre, tamaño y fecha). La biblioteca se guarda periódicamente durante el lote.
- **Tabla virtualizada**: solo se dibujan las filas visibles, de modo que búsqueda, filtros (energía, BPM, tonalidad, compatibles) y ordenación siguen siendo fluidos con decenas de miles de pistas.
- **Escritura de tags por lotes directamente en los archivos** (Chrome/Edge): al importar con *+ Carpeta* se pide permiso una sola vez para toda la carpeta. Si no hay permiso, se pueden guardar copias en otra carpeta o descargarlas.

Rendimiento medido (contenedor de 4 núcleos, 3 procesos): **240 pistas (~5,5 h de audio) analizadas en 48 s, sin errores**, y una tabla de 20 000 pistas que sigue filtrando y desplazándose con fluidez (ver `tests/stress.js`).

## Atajos de teclado

`Espacio` reproducir/pausa · `↑/↓` moverse · `Shift`/`Ctrl` + clic selección múltiple · `Ctrl+A` seleccionar todo ·
`1`–`8` saltar a cue · `Enter` reproducir · `Supr` quitar de la biblioteca.

## Estructura

```
index.html          interfaz
css/styles.css      estilos
js/analysis.js      motor DSP (tonalidad, BPM, energía, cues, forma de onda) — se ejecuta en Web Workers
js/camelot.js       notaciones y reglas de compatibilidad armónica
js/id3.js           lectura/escritura ID3v2
js/store.js         persistencia en IndexedDB
js/exporters.js     CSV, M3U8, rekordbox XML
js/app.js           aplicación (importación, cola, tabla, rueda, reproductor, Mix Builder)
tests/              pruebas (Node + Playwright)
```

## Pruebas

```bash
node tests/analysis.test.js   # motor de análisis con pistas sintéticas + reglas Camelot
node tests/id3.test.js        # lectura/escritura ID3
node tests/e2e.js <carpeta-audio> [carpeta-capturas]   # end-to-end en Chromium (Playwright)
node tests/stress.js <carpeta-con-muchos-audios>       # carga masiva + tabla con 20 000 pistas
```

## Limitaciones conocidas

- La escritura de tags solo admite MP3 por ahora (FLAC/AIFF/M4A se analizan y exportan, pero no se etiquetan).
- La escritura directa en los archivos requiere la File System Access API (Chrome/Edge). En Firefox/Safari se descargan copias.
- Los algoritmos son heurísticos: como cualquier detector automático, pueden fallar en pistas atonales, con muchos cambios de tonalidad o sin percusión.
