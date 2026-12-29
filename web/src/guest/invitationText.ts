import type { Locale } from '../i18n/locales'

// The .81 dictionaries ask for "a password". A public project link must make
// clear which password to enter, even if an account is signed in on this device.
// Keep these strings in the dynamically loaded guest entry only.
type Invitation = readonly [title: string, passwordHint: string]
const german: Invitation = [
	'Geteiltes Projekt',
	'Gib das Passwort aus der Einladung ein. Verwende hier niemals dein Kontopasswort.',
]

export const invitations: Record<Locale, Invitation> = {
	en: ['Shared project', 'Use the password from the sender. Never type your account password here.'],
	'de-DE': german,
	'de-swiss': german,
	'ru-RU': [
		'Общий проект',
		'Введите пароль от отправителя ссылки. Не вводите здесь пароль от своей учётной записи.',
	],
	'fr-FR': [
		'Projet partagé',
		'Utilisez le mot de passe reçu avec le lien. Ne saisissez jamais le mot de passe de votre compte ici.',
	],
	'vi-VN': [
		'Dự án được chia sẻ',
		'Dùng mật khẩu do người chia sẻ liên kết cung cấp. Không nhập mật khẩu tài khoản ở đây.',
	],
	'it-IT': [
		'Progetto condiviso',
		'Usa la password ricevuta con il link. Non inserire mai qui la password del tuo account.',
	],
	'cs-CZ': [
		'Sdílený projekt',
		'Použijte heslo od odesílatele odkazu. Nikdy sem nezadávejte heslo ke svému účtu.',
	],
	'pl-PL': [
		'Udostępniony projekt',
		'Użyj hasła od nadawcy linku. Nigdy nie wpisuj tutaj hasła do swojego konta.',
	],
	'nl-NL': [
		'Gedeeld project',
		'Gebruik het wachtwoord van de afzender van de link. Vul hier nooit het wachtwoord van je account in.',
	],
	'pt-PT': [
		'Projeto partilhado',
		'Utilize a palavra-passe de quem lhe enviou a ligação. Nunca introduza aqui a palavra-passe da sua conta.',
	],
	'zh-CN': ['共享项目', '请使用分享者提供的密码。请勿输入你的账户密码。'],
	'zh-TW': ['共享專案', '請使用分享者提供的密碼。請勿在這裡輸入你的帳號密碼。'],
	'no-NO': [
		'Delt prosjekt',
		'Bruk passordet du fikk fra den som delte lenken. Skriv aldri inn kontopassordet ditt her.',
	],
	'es-ES': [
		'Proyecto compartido',
		'Usa la contraseña de quien te envió el enlace. Nunca introduzcas aquí la contraseña de tu cuenta.',
	],
	'da-DK': [
		'Delt projekt',
		'Brug adgangskoden fra den, der delte linket. Indtast aldrig adgangskoden til din konto her.',
	],
	'ja-JP': [
		'共有プロジェクト',
		'リンクの送信者から受け取ったパスワードを使用してください。ここにアカウントのパスワードを入力しないでください。',
	],
	'hu-HU': [
		'Megosztott projekt',
		'A link küldőjétől kapott jelszót használd. Ide soha ne írd be a fiókod jelszavát.',
	],
	'ar-SA': [
		'مشروع مشترك',
		'استخدم كلمة المرور التي أرسلها من شارك الرابط معك. لا تُدخل كلمة مرور حسابك هنا أبداً.',
	],
	'fa-IR': [
		'پروژهٔ مشترک',
		'از گذرواژه‌ای که فرستندهٔ پیوند داده است استفاده کنید. هرگز گذرواژهٔ حساب خود را اینجا وارد نکنید.',
	],
	'sl-SI': [
		'Projekt v skupni rabi',
		'Uporabite geslo pošiljatelja povezave. Sem nikoli ne vnesite gesla svojega računa.',
	],
	'pt-BR': [
		'Projeto compartilhado',
		'Use a senha de quem enviou o link. Nunca digite aqui a senha da sua conta.',
	],
	'hr-HR': [
		'Dijeljeni projekt',
		'Upotrijebite lozinku pošiljatelja poveznice. Ovdje nikada ne unosite lozinku svog računa.',
	],
	'uk-UA': [
		'Спільний проєкт',
		'Скористайтеся паролем від відправника посилання. Ніколи не вводьте тут пароль від свого облікового запису.',
	],
	'lt-LT': [
		'Bendrinamas projektas',
		'Naudokite nuorodos siuntėjo pateiktą slaptažodį. Niekada čia neveskite savo paskyros slaptažodžio.',
	],
	'bg-BG': [
		'Споделен проект',
		'Използвайте паролата от подателя на връзката. Никога не въвеждайте тук паролата за профила си.',
	],
	'ko-KR': [
		'공유 프로젝트',
		'링크를 보낸 사람이 알려 준 비밀번호를 사용하세요. 여기에 계정 비밀번호를 입력하지 마세요.',
	],
	'tr-TR': [
		'Paylaşılan proje',
		'Bağlantıyı gönderen kişinin verdiği parolayı kullanın. Hesap parolanızı buraya asla girmeyin.',
	],
	'fi-FI': [
		'Jaettu projekti',
		'Käytä linkin lähettäjältä saamaasi salasanaa. Älä koskaan kirjoita tähän tilisi salasanaa.',
	],
	'he-IL': ['פרויקט משותף', 'יש להשתמש בסיסמה שנשלחה עם הקישור. אין להזין כאן את סיסמת החשבון שלך.'],
	'sv-SE': [
		'Delat projekt',
		'Använd lösenordet från den som delade länken. Ange aldrig lösenordet till ditt konto här.',
	],
	'el-GR': [
		'Κοινόχρηστο έργο',
		'Χρησιμοποιήστε τον κωδικό που λάβατε μαζί με τον σύνδεσμο. Μην πληκτρολογείτε ποτέ εδώ τον κωδικό του λογαριασμού σας.',
	],
}
