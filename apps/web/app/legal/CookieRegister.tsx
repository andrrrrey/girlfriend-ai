import { COOKIE_REGISTER } from "../../lib/consent";

/** Таблица реестра cookie и похожих технологий (Cookie Notice, раздел 2). */
export default function CookieRegister() {
  return (
    <div className="legal-table-wrap">
      <table className="legal-table">
        <thead>
          <tr>
            <th>Identifier</th>
            <th>Provider</th>
            <th>Type</th>
            <th>Purpose</th>
            <th>Duration</th>
            <th>Category</th>
          </tr>
        </thead>
        <tbody>
          {COOKIE_REGISTER.map((e) => (
            <tr key={e.name}>
              <td>{e.name}</td>
              <td>{e.provider}</td>
              <td>{e.type}</td>
              <td>{e.purpose}</td>
              <td>{e.duration}</td>
              <td>{e.category}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
