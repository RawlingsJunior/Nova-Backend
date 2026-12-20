// 6. Data sanitization against XSS
const sanitize = (data) => {
  if (typeof data === 'string') {
    return data.replace(/<[^>]*>/g, '');
  }
  if (Array.isArray(data)) {
    return data.map(item => sanitize(item));
  }
  if (typeof data === 'object' && data !== null) {
    const cleanObj = {};
    for (const key in data) {
      cleanObj[key] = sanitize(data[key]);
    }
    return cleanObj;
  }
  return data;
};

// Passwords are opaque input to bcrypt, including spaces and angle brackets.
function sanitizeBody(body, path) {
  const cleaned = sanitize(body);
  if (/^\/api\/auth\//i.test(path)) {
    for (const field of ['password', 'currentPassword', 'newPassword']) {
      if (typeof body[field] === 'string') cleaned[field] = body[field];
    }
  }
  return cleaned;
}

module.exports = { sanitize, sanitizeBody };
