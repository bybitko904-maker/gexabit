# GexaBit

## Установка

    rsync -av --exclude node_modules --exclude .env --exclude db.json ./ root@83.141.82.136:/opt/gexabit/
    ssh root@83.141.82.136 'bash /opt/gexabit/deploy/install.sh'
    ssh root@83.141.82.136 'nano /opt/gexabit/.env'   # BREVO_API_KEY, BOT_TOKEN, OWNER_ID
    ssh root@83.141.82.136 'bash /opt/gexabit/deploy/finish.sh'

## Почта

Brevo → Domains → gexabit.com должен быть Authenticated.
Ключ: SMTP & API → API Keys. Проверка: `node tools/test-mail.js you@example.com`

## Админ

Ctrl+Alt+A в консоли браузера, затем:
`admSelect('email')`, `admCredit(1,'USDT',100)`, `admAML()`, `admUnAML()`,
`admKYC(false)`, `admDecide(0,1)`, `admBroadcast('T','B')`,
`setPrice('BTCUSDT',65000)`, `setShift('BTC',5,1800)`, `resetPrice()`

## Бэкап

    (crontab -l; echo '10 4 * * * /opt/gexabit/deploy/backup.sh') | crontab -