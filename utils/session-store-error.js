const SESSION_STORE_UNAVAILABLE = 'SESSION_STORE_UNAVAILABLE'
const SESSION_STORE_MESSAGE = 'Сервис входа временно недоступен. Попробуйте позже.'

function sessionStoreUnavailable() {
  const error = new Error(SESSION_STORE_MESSAGE)
  error.code = SESSION_STORE_UNAVAILABLE
  return error
}

function isSessionStoreUnavailable(error) {
  return error?.code === SESSION_STORE_UNAVAILABLE
}

module.exports = { sessionStoreUnavailable, isSessionStoreUnavailable }
