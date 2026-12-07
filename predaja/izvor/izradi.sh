#!/bin/sh
# Ponovno izrađuje sadržaj mape predaja/ iz izvora.
# Pokretanje iz bilo koje mape:  sh predaja/izvor/izradi.sh [--testovi]
# Treba: Node.js (npm install), uv (za Typst). S --testovi se pokreću i svi testovi (oko minute)
# pa se njihov ispis sprema u rezultati-testova.txt.
set -e
cd "$(dirname "$0")/../.."

echo "1/3 kod"
cp project/main.py project/hladni_lanac.py project/sdcard.py project/ds1307.py wokwi/diagram.json predaja/kod/

echo "2/3 prezentacija"
node predaja/izvor/prezentacija.cjs

echo "3/3 izvještaj"
uv run --quiet --with typst python -c "import typst; typst.compile('predaja/izvor/izvjestaj.typ', output='predaja/izvjestaj.pdf', root='predaja')"

if [ "$1" = "--testovi" ]; then
  echo "testovi"
  {
    echo "Nadzor hladnog lanca - rezultati automatskih testova"
    echo "Datum: $(date '+%Y-%m-%d %H:%M'), kod: commit $(git rev-parse --short HEAD)"
    echo "Pokretanje: npm test   (= npm run test:py && npm run test:sim)"
    echo
    echo "===== 1. Testovi logike: hladni_lanac.py u obicnom Pythonu (npm run test:py) ====="
    python3 -m unittest discover -s test/python -v 2>&1
    echo
    echo "===== 2. Testovi u simulaciji: main.py na MicroPythonu u emulatoru mikrokontrolera RP2040 (npm run test:sim) ====="
    NO_COLOR=1 node --import tsx --test --test-reporter=spec "test/**/*.test.ts" 2>&1
  } > predaja/rezultati-testova.txt
fi
echo "gotovo: predaja/"
