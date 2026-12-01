import { describe, expect, it } from 'vitest';
import { parseConnectionUrl } from '../src/connectionUrl.ts';

const connection = (url: string) => parseConnectionUrl(url).connection;

describe('JDBC URLs', () => {
  it.each([
    ['jdbc:mysql://db:3307/shop?user=app&password=p%40ss', 'mysql', 'db', 3307],
    ['jdbc:mariadb://db/shop?user=app&password=p%40ss', 'mariadb', 'db', 3306],
    ['jdbc:postgresql://db/shop?user=app&password=p%40ss', 'postgresql', 'db', 5432],
    ['JDBC:PostgreSQL:shop?user=app&password=p%40ss', 'postgresql', 'localhost', 5432],
    ['jdbc:mysql://app:p%40ss@db/shop', 'mysql', 'db', 3306],
  ])('reads %s', (url, engine, host, port) => {
    const parsed = parseConnectionUrl(url);
    expect(parsed.connection).toEqual({ name: 'shop', engine, host, port, user: 'app', database: 'shop' });
    expect(parsed.password).toBe('p@ss');
    expect(parsed.redacted).not.toContain('p%40ss');
    expect(parsed.redacted.toLowerCase().startsWith('jdbc:')).toBe(true);
  });

  it('takes a "+" for a space where the JDBC driver does', () => {
    expect(parseConnectionUrl('jdbc:postgresql://db/shop?password=a+b').password).toBe('a b');
    expect(parseConnectionUrl('postgresql://db/shop?password=a+b').password).toBe('a+b');
  });
});

describe('SQLite URLs', () => {
  it.each([
    ['sqlite:/var/data/shop.db', '/var/data/shop.db'],
    ['sqlite:///var/data/shop.db', '/var/data/shop.db'],
    ['sqlite:////var/data/shop.db', '/var/data/shop.db'],
    ['sqlite:///var/My%20Data/shop.db', '/var/My Data/shop.db'],
    ['sqlite:///C:/data/shop.db', 'C:/data/shop.db'],
    ['sqlite:C:\\data\\shop.db', 'C:\\data\\shop.db'],
    ['sqlite://data/shop.db', 'data/shop.db'],
    ['sqlite:data/shop.db', 'data/shop.db'],
    ['jdbc:sqlite:/var/data/shop.db', '/var/data/shop.db'],
    ['jdbc:sqlite:/var/My Data/100%#/shop.db', '/var/My Data/100%#/shop.db'],
  ])('reads %s', (url, file) => {
    expect(connection(url)).toEqual({ name: 'shop.db', engine: 'sqlite', file });
  });
});

describe('TLS parameters', () => {
  it.each([
    ['postgres://db/shop?sslmode=disable', { tlsMode: 'disable' }],
    ['postgres://db/shop?sslmode=require', { tlsMode: 'require' }],
    ['jdbc:postgresql://db/shop?sslmode=verify-full&sslrootcert=/ca.pem', { tlsMode: 'verify-full', tlsCa: '/ca.pem' }],
    ['postgres://db/shop?sslcert=%2Fc.pem&sslkey=%2Fk.pem', { tlsCert: '/c.pem', tlsKey: '/k.pem' }],
    // libpq's and pgJDBC's meanings differ.
    ['postgres://db/shop?ssl=true', { tlsMode: 'require' }],
    ['jdbc:postgresql://db/shop?ssl=true', { tlsMode: 'verify-full' }],
    ['jdbc:postgresql://db/shop?ssl=true&sslmode=prefer', { tlsMode: 'prefer' }],
    ['mysql://db/shop?ssl-mode=VERIFY_IDENTITY&ssl-ca=/ca.pem', { tlsMode: 'verify-full', tlsCa: '/ca.pem' }],
    ['jdbc:mysql://db/shop?sslMode=PREFERRED', { tlsMode: 'prefer' }],
    ['jdbc:mysql://db/shop?useSSL=false', { tlsMode: 'disable' }],
    ['jdbc:mysql://db/shop?useSSL=true', { tlsMode: 'require' }],
    ['jdbc:mysql://db/shop?useSSL=true&requireSSL=true&verifyServerCertificate=true', { tlsMode: 'verify-ca' }],
    // MariaDB's driver checks the certificate unless told not to.
    ['jdbc:mariadb://db/shop?useSsl=true', { tlsMode: 'verify-full' }],
    ['jdbc:mariadb://db/shop?useSsl=true&trustServerCertificate=true', { tlsMode: 'require' }],
    ['jdbc:mariadb://db/shop?sslMode=trust&serverSslCert=/ca.pem', { tlsMode: 'require', tlsCa: '/ca.pem' }],
  ])('maps %s', (url, tls) => {
    const parsed = parseConnectionUrl(url);
    expect(parsed.connection).toEqual({ name: 'shop', engine: parsed.connection.engine, host: 'db', port: expect.any(Number), database: 'shop', ...tls });
    expect(parsed.unused).toEqual([]);
  });

  it.each([
    ['mysql://db/shop?serverVersion=8.0.32&charset=utf8mb4', ['serverVersion', 'charset']],
    ['postgres://db/shop?sslmode=allow', ['sslmode']],
    ['mysql://db/shop?sslmode=sideways', ['sslmode']],
    ['jdbc:postgresql://db/shop?sslpassword=hunter2&host=other', ['sslpassword', 'host']],
    ['sqlite:/var/shop.db?mode=ro', ['mode']],
    ['postgres://db/shop?ssl=maybe&__proto__=1&constructor=2', ['ssl', '__proto__', 'constructor']],
  ])('reports what %s has that is not used, by name only', (url, unused) => {
    const parsed = parseConnectionUrl(url);
    expect(parsed.unused).toEqual(unused);
    expect(parsed.connection).not.toHaveProperty('tlsMode');
  });

  it('keeps no secret parameter in the URL it shows', () => {
    const url = 'jdbc:mysql://db/shop?trustCertificateKeyStorePassword=hunter2&PWD=hunter3&charset=x';
    expect(parseConnectionUrl(url).redacted).toBe('jdbc:mysql://db/shop?charset=x');
  });
});

describe('unreadable or unsupported input', () => {
  const unrecognised = /not a url we recognise/i;
  const encode = /percent-encode/i;
  it.each([
    ['', unrecognised],
    ['hello', unrecognised],
    ['db.example:5432/shop', unrecognised],
    ['redis://app:hunter2@db/0', unrecognised],
    ['http://app:hunter2@db/shop', unrecognised],
    ['jdbc:oracle:thin:app/hunter2@db:1521:xe', unrecognised],
    ['jdbc:mysql:replication://db/shop', unrecognised],
    ['jdbc:db', unrecognised],
    ['mysql:shop', unrecognised],
    ['__proto__://db', unrecognised],
    ['constructor://db', unrecognised],
    ['mysql://app:hunter2@db:99999/shop', unrecognised],
    ['mysql://app:hunter2@db:0/shop', /port/i],
    ['mysql://app:hunter2@one,two/shop', /several hosts|host/i],
    ['jdbc:mysql://address=(host=db)(password=hunter2)/shop', /host/i],
    ['jdbc:mysql://(host=db,password=hunter2)/shop', /host|recognise/i],
    ['postgres://app:hunter2/x@db/shop', unrecognised],
    // What would otherwise end up, in part, as the database or a parameter, and so in a file.
    ['postgres://app:12/hunter2@db/shop', encode],
    ['postgres://app:12#hunter2@db/shop', encode],
    ['postgres://app:12?hunter2@db/shop', encode],
    ['jdbc:postgresql:app:hunter2@db', encode],
    ['postgres://app:hunter%2@db/shop', /%25/],
    ['postgres://db/shop?password=100%', /%25/],
    ['postgres://app:hunter2%00@db/shop', /control character/i],
    ['mysql:/\n/app:hunter2@db/shop', /control character|one line/i],
    ['mysql://db/shop/extra', /database/i],
    ['sqlite:', /file/i],
    ['sqlite:///', /file/i],
    ['sqlite::memory:', /memory/i],
    ['jdbc:sqlite::memory:', /memory/i],
    ['sqlite:///tmp/a%00b', /control character/i],
    [`mysql://db/${'a'.repeat(5000)}`, /too long/i],
  ])('refuses %j, without repeating what may be a password', (url, message) => {
    expect(() => parseConnectionUrl(url)).toThrow(message);
    expect(() => parseConnectionUrl(url)).not.toThrow(/hunter/);
  });

  it('decodes the database and a host that is not ASCII', () => {
    expect(connection('mysql://bücher.example/my%20shop/')).toMatchObject({ host: 'bücher.example', database: 'my shop' });
  });
});

describe('credentials', () => {
  it.each([
    ['postgres://j%C3%BCrgen%40corp:p%40ss%3Aw%2Frd%20%25@db/shop', 'jürgen@corp', 'p@ss:w/rd %', 'postgres://j%C3%BCrgen%40corp@db/shop'],
    ['mysql://app:a@b:c@db/shop', 'app', 'a@b:c', 'mysql://app@db/shop'],
    ['mysql://app:se+cret@db:3306/shop?x=1', 'app', 'se+cret', 'mysql://app@db:3306/shop?x=1'],
    ['mysql://:secret@db/shop', undefined, 'secret', 'mysql://db/shop'],
    ['postgresql://db/shop?user=app&password=a%26b+c&x=1', 'app', 'a&b+c', 'postgresql://db/shop?user=app&x=1'],
    ['postgresql://db/shop?password=secret', undefined, 'secret', 'postgresql://db/shop'],
    // As the drivers do, a parameter wins over what is before the host.
    ['postgres://one:first@db/shop?user=two&password=second', 'two', 'second', 'postgres://one@db/shop?user=two'],
  ])('reads %s', (url, user, password, redacted) => {
    const parsed = parseConnectionUrl(url);
    expect(parsed.connection).toMatchObject({ database: 'shop', host: 'db' });
    expect((parsed.connection as { user?: string }).user).toBe(user);
    expect(parsed.password).toBe(password);
    expect(parsed.redacted).toBe(redacted);
  });
});

describe('server URLs', () => {
  it.each([
    ['mysql://app@db.example:3307/shop', 'mysql', 'db.example', 3307],
    ['mariadb://app@db.example/shop', 'mariadb', 'db.example', 3306],
    ['postgres://app@db.example/shop', 'postgresql', 'db.example', 5432],
    ['postgresql://app@[::1]:6000/shop', 'postgresql', '::1', 6000],
    ['  MySQL://app@10.0.0.7/shop\n', 'mysql', '10.0.0.7', 3306],
  ])('reads %s', (url, engine, host, port) => {
    expect(connection(url)).toEqual({ name: 'shop', engine, host, port, user: 'app', database: 'shop' });
  });

  it('is on localhost, with no user or database, when the URL names none', () => {
    expect(connection('postgres:///')).toEqual({ name: 'localhost', engine: 'postgresql', host: 'localhost', port: 5432 });
  });
});
