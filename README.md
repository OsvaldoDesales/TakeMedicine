# TakeMedicine - Prototipo funcional

Prototipo web (HTML + JavaScript, sin dependencias) del motor de recordatorios con red de apoyo familiar.

## Cómo ejecutarlo
1. Abre `index.html` en cualquier navegador.
2. Pulsa "Cargar datos de ejemplo" y usa el simulador de tiempo (+10, +30 min) para ver el escalamiento.

## Pruebas automatizadas
    node tests/tests.js

## Estructura
- `src/core.js`: lógica de negocio (medicamentos, tomas, escalamiento, cuidadores, historial).
- `index.html`: interfaz del prototipo.
- `tests/tests.js`: 14 casos de prueba; guarda `tests/resultados.json`.
