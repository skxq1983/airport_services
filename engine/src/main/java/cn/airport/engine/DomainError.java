package cn.airport.engine;

final class DomainError extends RuntimeException {
    final int status;
    DomainError(int status, String message) { super(message); this.status=status; }
    static DomainError invalid(String message) { return new DomainError(422,message); }
    static DomainError conflict(String message) { return new DomainError(409,message); }
    static DomainError missing() { return new DomainError(404,"记录不存在或超出范围"); }
}
