# Biblioteca de Leo

Fichas cortas que Leo manda cuando alguien quiere aprender de plata ("aprender", "enseñame de deudas",
"¿qué es un CDT?"). Las lee `services/financeLibrary.js`. Idea tomada de Kebo (23 dic 2026).

## Cómo agregar una ficha

1. Copiá una ficha de esta carpeta y cambiale el nombre: el nombre del archivo, sin `.md`, es su id
   (solo minúsculas y guiones, por ejemplo `pension-voluntaria.md`).
2. Primera línea: `# Título` (es lo que se ve en la lista).
3. Segunda línea: `palabras: ...` con las palabras con que la gente pregunta, separadas por comas. Una palabra
   suelta vale 2 puntos y una frase ("fondo de emergencia") vale 3; hacen falta 2 puntos para que Leo responda con la
   ficha. No pongas palabras de otras cosas de Leo (saldo, meta, gasto, resumen), porque taparían esos comandos.
4. Después de una línea en blanco va el texto: en voseo, corto (8 a 12 líneas), sin culpa ni miedo, como opciones y
   no como órdenes. Nada de tasas, topes ni montos que cambian cada año: si hace falta, decí dónde se consultan.
5. Corré `node test_finance_biblioteca.js` (revisa que todas las fichas se lean bien).

Leo agrega solo el aviso de que no es asesor financiero.
