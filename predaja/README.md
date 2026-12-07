# Predaja: Nadzor hladnog lanca (tema 10)

Internet stvari, drugi programski zadatak. Grupa 10: Luka Batarelo, Marko Pribisalić, Josip Šeketa.

## Što se predaje

| Traži se | Datoteka |
|---|---|
| Izvorni kod | [`kod/`](kod/): `main.py`, `hladni_lanac.py`, `sdcard.py`, `ds1307.py` i `diagram.json` za Wokwi |
| Shema spajanja | [`shema-spajanja.png`](shema-spajanja.png) (tablica spojeva je u izvještaju) |
| Izvještaj (PDF, 5 stranica) | [`izvjestaj.pdf`](izvjestaj.pdf) |
| Prezentacija (10 slajdova) | [`prezentacija.pptx`](prezentacija.pptx) |
| Poveznica na projekt u simulatoru | [`poveznice.md`](poveznice.md) |

Prilog: [`rezultati-testova.txt`](rezultati-testova.txt) je potpuni ispis automatskih
testova, s imenom i rezultatom svakog od 123 testa.

## Izvori (ne predaju se)

Mapa [`izvor/`](izvor/) sadrži ono iz čega nastaju izvještaj i prezentacija:

| Datoteka | Što je |
|---|---|
| `izvor/izvjestaj.typ` | tekst izvještaja ([Typst](https://typst.app)) |
| `izvor/prezentacija.cjs` | skripta koja izrađuje prezentaciju |
| `izvor/slike/` | snimke iz Wokwija korištene u izvještaju i prezentaciji |
| `izvor/izradi.sh` | ponovno izrađuje sve u ovoj mapi |

Nakon promjene koda ili teksta:

```sh
sh predaja/izvor/izradi.sh             # kod/, prezentacija i izvještaj
sh predaja/izvor/izradi.sh --testovi   # isto, uz novi rezultati-testova.txt (oko minute)
```
