package cn.airport.engine;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Destructive only within one fresh XRC simulation flight. Run before delivering its queued message,
 * or in a disposable simulation environment with the consumer stopped. Reads credentials from the environment.
 */
public class RecoveryProbe {
    public static void main(String[] args) {
        if(args.length!=3 || !args[0].matches("XRC[0-9A-F]{5}") || !args[1].startsWith(args[0]+"-"))
            throw new IllegalArgumentException("Expected isolated XRC airport, flight and event ID");
        String airport=args[0],flight=args[1],event=args[2];
        var ds=new DriverManagerDataSource(System.getenv("JDBC_URL"),System.getenv("DB_USER"),System.getenv("DB_PASSWORD"));
        var s=new Store(new JdbcTemplate(ds));
        var tx=new TransactionTemplate(new DataSourceTransactionManager(ds));
        var projection=new FlightProcessor(s,new Eligibility(s,new TravelSchedule(s)));
        assertCount(s,flight,0);

        tx.executeWithoutResult(status->{
            projection.apply(airport,flight,event,1);
            assertCount(s,flight,1);
            status.setRollbackOnly();
        });
        assertCount(s,flight,0);
        if(s.one("SELECT flight_id FROM engine_cursor WHERE flight_id=?",flight)!=null)
            throw new AssertionError("rolled back transaction advanced cursor");

        tx.executeWithoutResult(status->projection.apply(airport,flight,event,1));
        assertCount(s,flight,1);
        var before=s.need("SELECT task_id,task_version,flight_revision FROM task WHERE flight_id=?",flight);
        // Simulate redelivery after commit but before delivery acknowledgement.
        tx.executeWithoutResult(status->projection.apply(airport,flight,event,1));
        assertCount(s,flight,1);
        var after=s.need("SELECT task_id,task_version,flight_revision FROM task WHERE flight_id=?",flight);
        if(!before.equals(after)) throw new AssertionError("duplicate advanced the task");
        System.out.println("PASS rollback: no inbox/task/cursor; commit and redelivery: exactly one inbox/task/slot, version="+after.get("task_version"));
    }
    private static void assertCount(Store s,String flight,long expected) {
        String[] sql={"SELECT COUNT(*) FROM engine_inbox WHERE flight_id=?","SELECT COUNT(*) FROM task WHERE flight_id=?",
                      "SELECT COUNT(*) FROM slot sl JOIN task t ON t.task_id=sl.task_id WHERE t.flight_id=?"};
        for(var q:sql) {
            Long actual=s.db.queryForObject(q,Long.class,flight);
            if(actual==null || actual!=expected) throw new AssertionError(q+" expected "+expected+" got "+actual);
        }
    }
}
