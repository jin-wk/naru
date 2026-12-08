/** 메일 제출용 포트만 허용한다. 465는 접속부터 TLS, 나머지는 STARTTLS를 요구한다. 웹 화면도 함께 쓴다. */
export const SMTP_PORTS = [465, 587, 2525];
